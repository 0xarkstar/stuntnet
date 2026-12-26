#![no_std]
// Build as src/lib.rs with the floor_swap manifest and lockfile (rename
// the package to nested in both), using stellar contract build --locked.
use soroban_sdk::{
    contract, contracterror, contractimpl, symbol_short, token, Address, Env, Symbol,
};

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    Paused = 8,
    RequestTimedOut = 10,
}

#[contract]
pub struct Nested;

#[contractimpl]
impl Nested {
    pub fn __constructor(env: Env, asset: Address, mode: Symbol) -> Result<(), Error> {
        if mode == symbol_short!("budget") {
            loop {}
        }
        if mode == symbol_short!("catch") {
            return Self::caught(env, asset);
        }
        if mode == symbol_short!("pass") {
            let me = env.current_contract_address();
            token::Client::new(&env, &asset).transfer(&me, &me, &-1);
        }
        Ok(())
    }

    pub fn caught(env: Env, asset: Address) -> Result<(), Error> {
        let me = env.current_contract_address();
        if token::Client::new(&env, &asset)
            .try_transfer(&me, &me, &-1)
            .is_err()
        {
            return Err(Error::RequestTimedOut);
        }
        Ok(())
    }
}
