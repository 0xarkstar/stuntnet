use super::*;

fn request() -> Value {
    let hf = HostFunction::CreateContract(CreateContractArgs {
        contract_id_preimage: ContractIdPreimage::Asset(Asset::Native),
        executable: ContractExecutable::StellarAsset,
    });
    let src = AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([1; 32])));
    json!({
        "protocol": 30, "seq": 100, "time": 1000,
        "network": STANDARD.encode([2; 32]), "reserve": 5_000_000,
        "temp": 16, "persistent": 300, "max": 500,
        "hf": encode(&hf).unwrap(), "src": encode(&src).unwrap(),
        "base": {}, "overlay": {}
    })
}

fn invoke(input: &Value) -> Value {
    execute(input.to_string().as_bytes())
}

#[test]
fn discovery_never_returns_speculative_writes() {
    let mut input = request();
    let probe = invoke(&input);
    let missing = probe["miss"].as_array().unwrap();
    assert_eq!(missing.len(), 1);
    assert!(probe.get("writes").is_none());
    assert!(probe.get("ret").is_none());

    let key = missing[0].as_str().unwrap();
    input["base"][key] = Value::Null;
    let created = invoke(&input);
    assert!(matches!(decode(&created["ret"]), Ok(ScVal::Address(_))));
    assert_eq!(created["ttl"][key], 399);
    let resources: SorobanResources = decode(&created["resources"]).unwrap();
    assert_eq!(created["cpu"], resources.instructions);
    assert_eq!(resources.footprint.read_write.len(), 1);
    assert!(created["memory"].as_u64().unwrap() > 0);

    input["overlay"] = created["writes"].clone();
    let duplicate = invoke(&input);
    assert!(duplicate["error"].is_string());
    assert!(duplicate.get("writes").is_none());
    assert!(decode::<DiagnosticEvent>(&duplicate["diagnostics"][0]).is_ok());
}

#[test]
fn snapshot_collects_distinct_missing_keys_and_honors_tombstones() {
    let mut input = request();
    let keys = [1, 2, 3].map(|id| {
        Rc::new(LedgerKey::Account(LedgerKeyAccount {
            account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([id; 32]))),
        }))
    });
    let deleted = encode(keys[0].as_ref()).unwrap();
    input["base"][&deleted] = json!(["bad", null]);
    input["overlay"][&deleted] = Value::Null;
    let snapshot = Snapshot {
        input,
        missing: RefCell::default(),
    };
    for key in keys.iter().chain(&keys) {
        assert!(snapshot.get(key).unwrap().is_none());
    }
    assert_eq!(snapshot.missing.borrow().len(), 2);
    assert!(!snapshot.missing.borrow().contains(&deleted));
}

#[test]
fn malformed_inputs_return_errors() {
    assert!(execute(&b"{"[..])["error"].is_string());
    for (field, bad) in [
        ("seq", json!(1u64 << 32)),
        ("seq", json!(u32::MAX)),
        ("auth", json!(["bad"])),
        ("hf", json!("AAAAAA==")),
        ("network", json!("")),
        ("seed", json!(0)),
    ] {
        let mut input = request();
        input[field] = bad;
        assert!(invoke(&input)["error"].is_string(), "{field}");
    }
    let mut input = request();
    let probe = invoke(&input);
    let key = probe["miss"][0].as_str().unwrap();
    input["base"][key] = json!(["invalid", 500]);
    let result = invoke(&input);
    assert!(result["error"].is_string());
    assert!(result.get("writes").is_none());
}

#[test]
fn network_budget_uses_transaction_limits_and_both_cost_tables() {
    let limits = ConfigSettingEntry::ContractComputeV0(ConfigSettingContractComputeV0 {
        ledger_max_instructions: 1000,
        tx_max_instructions: 100,
        tx_memory_limit: 200,
        ..Default::default()
    });
    let costs = |const_term| {
        let entry = ContractCostParamEntry {
            const_term,
            ..Default::default()
        };
        ContractCostParams(
            vec![entry; ContractCostType::VARIANTS.len()]
                .try_into()
                .unwrap(),
        )
    };
    let mut input = request();
    input["budget"] = json!({
        "compute": encode(&limits).unwrap(),
        "cpu": encode(&ConfigSettingEntry::ContractCostParamsCpuInstructions(costs(3))).unwrap(),
        "memory": encode(&ConfigSettingEntry::ContractCostParamsMemoryBytes(costs(7))).unwrap(),
    });
    let b = budget(&input).unwrap();
    b.charge(ContractCostType::WasmInsnExec, None).unwrap();
    assert_eq!(b.get_cpu_insns_remaining().unwrap(), 97);
    assert_eq!(b.get_mem_bytes_remaining().unwrap(), 193);

    input["budget"]["cpu"] = Value::Null;
    assert!(invoke(&input)["error"].is_string());
}
