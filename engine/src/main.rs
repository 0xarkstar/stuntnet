use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use soroban_env_host::{
    budget::Budget,
    e2e_invoke::{invoke_host_function_in_recording_mode, RecordingInvocationAuthMode},
    ledger_info::get_key_durability,
    storage::{EntryWithLiveUntil, SnapshotSource},
    xdr::*,
    HostError, LedgerInfo, DEFAULT_XDR_RW_LIMITS,
};
use std::{cell::RefCell, collections::BTreeSet, rc::Rc};

type Checked<T> = Result<T, &'static str>;

fn decode<T: ReadXdr>(value: &Value) -> Checked<T> {
    let bytes = STANDARD
        .decode(value.as_str().ok_or("expected XDR string")?)
        .map_err(|_| "invalid base64")?;
    let limits = Limits {
        len: bytes.len(),
        ..DEFAULT_XDR_RW_LIMITS
    };
    T::from_xdr(bytes, limits).map_err(|_| "invalid XDR")
}

fn encode(value: &impl WriteXdr) -> Checked<String> {
    value
        .to_xdr_base64(DEFAULT_XDR_RW_LIMITS)
        .map_err(|_| "XDR encoding failed")
}

fn encode_all(values: &[impl WriteXdr]) -> Checked<Vec<String>> {
    values.iter().map(encode).collect()
}

fn number(value: &Value) -> Checked<u32> {
    value
        .as_u64()
        .and_then(|n| n.try_into().ok())
        .ok_or("expected u32")
}

fn bytes32(value: &Value) -> Checked<[u8; 32]> {
    STANDARD
        .decode(value.as_str().ok_or("expected base64 string")?)
        .map_err(|_| "invalid base64")?
        .try_into()
        .map_err(|_| "expected 32 bytes")
}

fn ledger(input: &Value) -> Checked<LedgerInfo> {
    let info = LedgerInfo {
        protocol_version: number(&input["protocol"])?,
        sequence_number: number(&input["seq"])?,
        timestamp: input["time"].as_u64().ok_or("expected timestamp")?,
        network_id: bytes32(&input["network"])?,
        base_reserve: number(&input["reserve"])?,
        min_temp_entry_ttl: number(&input["temp"])?,
        min_persistent_entry_ttl: number(&input["persistent"])?,
        max_entry_ttl: number(&input["max"])?,
    };
    if info.min_temp_entry_ttl == 0
        || info.min_persistent_entry_ttl == 0
        || info.min_temp_entry_ttl.max(info.min_persistent_entry_ttl) > info.max_entry_ttl
        || info.max_live_until_ledger_checked().is_none()
    {
        return Err("invalid TTL settings");
    }
    Ok(info)
}

struct Snapshot {
    input: Value,
    missing: RefCell<BTreeSet<String>>,
}

fn entry(key: &LedgerKey, pair: &Value) -> Checked<EntryWithLiveUntil> {
    let pair = pair
        .as_array()
        .filter(|v| v.len() == 2)
        .ok_or("expected entry pair")?;
    let entry: LedgerEntry = decode(&pair[0])?;
    if &entry.to_key() != key {
        return Err("ledger key mismatch");
    }
    let live = if pair[1].is_null() {
        None
    } else {
        Some(number(&pair[1])?)
    };
    if live.is_some() != get_key_durability(key).is_some() {
        return Err("invalid TTL for ledger entry");
    }
    Ok((Rc::new(entry), live))
}

impl SnapshotSource for Snapshot {
    fn get(&self, key: &Rc<LedgerKey>) -> Result<Option<EntryWithLiveUntil>, HostError> {
        let invalid = |_| HostError::from((ScErrorType::Storage, ScErrorCode::InvalidInput));
        let k = encode(key.as_ref()).map_err(invalid)?;
        let state = self.input["overlay"]
            .get(&k)
            .or_else(|| self.input["base"].get(&k));
        match state {
            // Continue speculatively to discover other independent reads.
            // No results from an incomplete run may be applied.
            None => {
                self.missing.borrow_mut().insert(k);
                Ok(None)
            }
            Some(Value::Null) => Ok(None),
            Some(pair) => entry(key, pair).map(Some).map_err(invalid),
        }
    }
}

fn budget(input: &Value) -> Checked<Budget> {
    let Some(config) = input.get("budget") else {
        return Ok(Budget::default());
    };
    let (
        ConfigSettingEntry::ContractComputeV0(limits),
        ConfigSettingEntry::ContractCostParamsCpuInstructions(cpu),
        ConfigSettingEntry::ContractCostParamsMemoryBytes(memory),
    ) = (
        decode(&config["compute"])?,
        decode(&config["cpu"])?,
        decode(&config["memory"])?,
    )
    else {
        return Err("invalid budget settings");
    };
    if limits.tx_max_instructions <= 0 || limits.tx_memory_limit == 0 {
        return Err("invalid compute limits");
    }
    let count = ContractCostType::VARIANTS.len();
    if cpu.0.len() != count || memory.0.len() != count {
        return Err("incomplete cost parameters");
    }
    let instructions = limits.tx_max_instructions as u64;
    let bytes = u64::from(limits.tx_memory_limit);
    // Match soroban-simulation's shadow limits for recording and module parsing.
    Budget::try_from_configs_with_shadow_limits(
        instructions,
        bytes,
        instructions.saturating_mul(10),
        bytes.saturating_mul(2),
        cpu,
        memory,
    )
    .map_err(|_| "invalid cost parameters")
}

fn run(input: Value) -> Checked<Value> {
    let info = ledger(&input)?;
    let hf = decode(&input["hf"])?;
    let src = decode(&input["src"])?;
    let seed = input
        .get("seed")
        .map(bytes32)
        .transpose()?
        .unwrap_or([0; 32]);
    let auth = match input.get("auth") {
        None => RecordingInvocationAuthMode::recording(false, false),
        Some(Value::Array(a)) => {
            RecordingInvocationAuthMode::Enforcing(a.iter().map(decode).collect::<Checked<_>>()?)
        }
        _ => return Err("expected authorization array"),
    };
    if !input["base"].is_object() || !input["overlay"].is_object() {
        return Err("expected base and overlay objects");
    }
    let budget = budget(&input)?;
    let snap = Rc::new(Snapshot {
        input,
        missing: RefCell::default(),
    });
    let mut diagnostics = Vec::new();
    let result = invoke_host_function_in_recording_mode(
        &budget,
        true,
        &hf,
        &src,
        auth,
        info,
        snap.clone(),
        seed,
        &mut diagnostics,
    );
    if !snap.missing.borrow().is_empty() {
        return Ok(json!({"miss": &*snap.missing.borrow()}));
    }
    let mut output = json!({
        "diagnostics": encode_all(&diagnostics)?,
        "cpu": budget.get_cpu_insns_consumed().map_err(|_| "CPU measurement failed")?,
        "memory": budget.get_mem_bytes_consumed().map_err(|_| "memory measurement failed")?,
    });
    let result = match result {
        Ok(r) => r,
        Err(e) => {
            output["error"] = json!(format!("{:?}", e.error));
            return Ok(output);
        }
    };
    output["resources"] = json!(encode(&result.resources)?);
    output["restored"] = json!(result.restored_rw_entry_indices);
    output["auths"] = json!(encode_all(&result.auth)?);
    output["events"] = json!(encode_all(&result.contract_events)?);
    match result.invoke_result {
        Ok(v) => output["ret"] = json!(encode(&v)?),
        Err(e) => {
            output["error"] = json!(format!("{:?}", e.error));
            return Ok(output);
        }
    }
    let mut writes = json!({});
    let mut ttl = json!({});
    for c in result.ledger_changes {
        let k = STANDARD.encode(c.encoded_key);
        let live = c.ttl_change.map(|t| {
            if t.new_live_until_ledger > t.old_live_until_ledger {
                ttl[&k] = json!(t.new_live_until_ledger);
            }
            t.new_live_until_ledger
        });
        if !c.read_only {
            writes[k] = match c.encoded_new_value {
                Some(bytes) => json!([STANDARD.encode(bytes), live]),
                None => Value::Null,
            };
        }
    }
    output["writes"] = writes;
    output["ttl"] = ttl;
    Ok(output)
}

fn execute(input: impl std::io::Read) -> Value {
    serde_json::from_reader(input)
        .map_err(|_| "invalid JSON")
        .and_then(run)
        .unwrap_or_else(|error| json!({ "error": error }))
}

fn main() {
    println!("{}", execute(std::io::stdin().lock()));
}

#[cfg(test)]
mod tests;
