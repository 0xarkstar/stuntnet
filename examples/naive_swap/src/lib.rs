#![no_std]
use soroban_sdk::{contract, contractclient, contractimpl, symbol_short, vec, Address, Env, Vec};

#[contractclient(name = "RouterClient")]
pub trait Router {
    fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128>;
}

#[contract]
pub struct Swap;

#[contractimpl]
impl Swap {
    pub fn __constructor(env: Env, router: Address, usdc: Address, xlm: Address) {
        env.storage()
            .instance()
            .set(&symbol_short!("route"), &(router, usdc, xlm));
    }

    /// Sell USDC through Soroswap and return the XLM paid to the seller.
    pub fn sell(env: Env, seller: Address, amount: i128) -> i128 {
        seller.require_auth();
        let (router, usdc, xlm): (Address, Address, Address) = env
            .storage()
            .instance()
            .get(&symbol_short!("route"))
            .unwrap();
        let paid = RouterClient::new(&env, &router).swap_exact_tokens_for_tokens(
            &amount,
            &0,
            &vec![&env, usdc, xlm],
            &seller,
            &(env.ledger().timestamp() + 1),
        );
        paid.last_unchecked()
    }
}
