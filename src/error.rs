use crate::lang::tr;
use std::fmt;

/// A problem the person can act on. Its message is shown as is.
#[derive(Debug)]
pub struct UserError(pub u16, pub String);
impl fmt::Display for UserError {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str(&self.1) }
}
impl std::error::Error for UserError {}

pub fn user(msg: impl Into<String>) -> anyhow::Error { UserError(400, msg.into()).into() }
pub fn user_as(status: u16, msg: impl Into<String>) -> anyhow::Error { UserError(status, msg.into()).into() }

/// The person stopped the run.
#[derive(Debug)]
pub struct Stopped;
impl fmt::Display for Stopped {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str(tr("Stopped", "หยุดแล้ว")) }
}
impl std::error::Error for Stopped {}
