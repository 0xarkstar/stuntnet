#![no_std]
//! Sells one token for another through a Soroswap router, but never below a
//! floor price. The price impact of the sale itself counts.
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, vec, Address, Env, Vec,
};

/// Prices are units of the bought token for this many units of the sold one,
/// which is one whole token at seven decimals.
const UNIT: i128 = 10_000_000;

#[contractclient(name = "RouterClient")]
pub trait Router {
    fn router_get_amounts_out(env: Env, amount_in: i128, path: Vec<Address>) -> Vec<i128>;
    fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128>;
}

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    /// The pool would pay less than the floor price.
    BelowFloor = 1,
    /// The amount and the floor must be above zero.
    NotPositive = 2,
}

#[contracttype]
#[derive(Clone)]
pub struct Config {
    pub owner: Address,
    pub router: Address,
    pub sell: Address,
    pub buy: Address,
    pub floor: i128,
}

#[contracttype]
enum Key {
    Config,
}

#[contract]
pub struct FloorSwap;

#[contractimpl]
impl FloorSwap {
    pub fn __constructor(
        env: Env,
        owner: Address,
        router: Address,
        sell: Address,
        buy: Address,
        floor: i128,
    ) -> Result<(), Error> {
        save(&env, &Config { owner, router, sell, buy, floor })
    }

    /// Sell `amount` for `seller` and return what the pool paid.
    pub fn swap_with_floor(env: Env, seller: Address, amount: i128) -> Result<i128, Error> {
        seller.require_auth();
        let config = load(&env);
        if Self::quote(env.clone(), amount)? < config.floor {
            return Err(Error::BelowFloor);
        }
        let paid = RouterClient::new(&env, &config.router).swap_exact_tokens_for_tokens(
            &amount,
            &(amount * config.floor / UNIT),
            &vec![&env, config.sell, config.buy],
            &seller,
            // Soroswap wants a deadline later than the current ledger.
            &(env.ledger().timestamp() + 1),
        );
        Ok(paid.last_unchecked())
    }

    /// The average price the pool would pay for `amount` right now.
    pub fn quote(env: Env, amount: i128) -> Result<i128, Error> {
        if amount <= 0 {
            return Err(Error::NotPositive);
        }
        let config = load(&env);
        let paid = RouterClient::new(&env, &config.router)
            .router_get_amounts_out(&amount, &vec![&env, config.sell, config.buy]);
        Ok(paid.last_unchecked() * UNIT / amount)
    }

    pub fn floor(env: Env) -> i128 {
        load(&env).floor
    }

    /// Only the owner can move the floor.
    pub fn set_floor(env: Env, price: i128) -> Result<(), Error> {
        let config = load(&env);
        config.owner.require_auth();
        save(&env, &Config { floor: price, ..config })
    }
}

fn load(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).unwrap()
}

fn save(env: &Env, config: &Config) -> Result<(), Error> {
    if config.floor <= 0 {
        return Err(Error::NotPositive);
    }
    env.storage().instance().set(&Key::Config, config);
    Ok(())
}

#[cfg(test)]
mod test;
