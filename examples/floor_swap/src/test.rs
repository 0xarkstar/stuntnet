use super::*;
use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::IntoVal;

/// Pays 8 for 1, and 1 less for every 100 whole tokens sold.
#[contract]
struct StubRouter;

#[contractimpl]
impl StubRouter {
    pub fn router_get_amounts_out(env: Env, amount_in: i128, _path: Vec<Address>) -> Vec<i128> {
        vec![&env, amount_in, amount_in * 8 - amount_in * amount_in / (100 * UNIT)]
    }
    pub fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128> {
        to.require_auth();
        assert!(deadline > env.ledger().timestamp());
        let out = Self::router_get_amounts_out(env, amount_in, path);
        assert!(out.last_unchecked() >= amount_out_min);
        out
    }
}

fn setup(env: &Env) -> (FloorSwapClient<'_>, Address) {
    let owner = Address::generate(env);
    let router = env.register(StubRouter, ());
    let (sell, buy) = (Address::generate(env), Address::generate(env));
    let id = env.register(FloorSwap, (&owner, &router, &sell, &buy, 7 * UNIT));
    (FloorSwapClient::new(env, &id), owner)
}

#[test]
fn sells_down_to_the_floor_and_no_further() {
    let env = Env::default();
    env.mock_all_auths();
    let (swap, _) = setup(&env);
    let seller = Address::generate(&env);
    assert_eq!(swap.quote(&(50 * UNIT)), 75_000_000);
    assert_eq!(swap.swap_with_floor(&seller, &(100 * UNIT)), 700 * UNIT);
    assert_eq!(swap.try_swap_with_floor(&seller, &(101 * UNIT)), Err(Ok(Error::BelowFloor)));
    swap.set_floor(&(6 * UNIT));
    assert_eq!(swap.swap_with_floor(&seller, &(101 * UNIT)), 7_059_900_000);
}

#[test]
fn refuses_zero_and_negative_values() {
    let env = Env::default();
    env.mock_all_auths();
    let (swap, _) = setup(&env);
    assert_eq!(swap.try_quote(&0), Err(Ok(Error::NotPositive)));
    assert_eq!(swap.try_swap_with_floor(&Address::generate(&env), &-1), Err(Ok(Error::NotPositive)));
    assert_eq!(swap.try_set_floor(&0), Err(Ok(Error::NotPositive)));
    assert_eq!(swap.floor(), 7 * UNIT);
}

#[test]
fn only_the_owner_moves_the_floor() {
    let env = Env::default();
    let (swap, owner) = setup(&env);
    let price = 6 * UNIT;
    for (address, allowed) in [(Address::generate(&env), false), (owner, true)] {
        let invoke = MockAuthInvoke {
            contract: &swap.address,
            fn_name: "set_floor",
            args: (price,).into_val(&env),
            sub_invokes: &[],
        };
        let auth = MockAuth { address: &address, invoke: &invoke };
        assert_eq!(swap.mock_auths(&[auth]).try_set_floor(&price).is_ok(), allowed);
    }
}
