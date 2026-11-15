//! The daemon and browser use the same Rust editing crate.
pub use mh_edit_kernel::*;
#[cfg(test)]
mod tests;
