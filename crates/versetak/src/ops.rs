//! `op-create` and `op-end`: a developer's way to an op without the site.

use std::path::PathBuf;
use std::process::ExitCode;

use vt_hub::{HubError, IdentityStore, OpCode, OpPlan, OpState, Shape};

use crate::command::{Fatal, finish, hub_sentence, named_or, sign_in_with, with_runtime};

/// What an op is to look like.
pub struct CreateOptions {
    pub shape: Shape,
    /// For a company.
    pub platoons: Option<u8>,
    /// In each platoon, for a platoon or a company.
    pub squads: Option<u8>,
    pub name: Option<String>,
    /// Whose op it is (default: the player's own identity file).
    pub identity: Option<PathBuf>,
}

impl CreateOptions {
    pub(crate) fn plan(&self) -> Result<OpPlan, Fatal> {
        OpPlan::new(self.shape, self.platoons, self.squads, self.name.as_deref())
            .map_err(Fatal::setup)
    }
}

/// Creates an op and prints its code and its invite link.
pub fn create(options: CreateOptions) -> ExitCode {
    finish(with_runtime(|runtime| {
        let plan = options.plan()?;
        let identity = named_or(options.identity, IdentityStore::default_path)?;
        let mut session = sign_in_with(runtime, &identity)?;
        let op = runtime.block_on(session.create_op(&plan))?;
        tell!("{op}");
        tell!("{}", session.invite_link(&op));
        Ok(())
    }))
}

/// Deletes an op that the same identity created.
pub fn end(op: &OpCode, identity: Option<PathBuf>) -> ExitCode {
    finish(with_runtime(|runtime| {
        let identity = named_or(identity, IdentityStore::default_path)?;
        let mut session = sign_in_with(runtime, &identity)?;
        let ended = runtime.block_on(async {
            match session.op_state(op).await? {
                OpState::Open => session.end_op(op).await.map(|()| None),
                OpState::Ended => Ok(Some(format!("Op {op} has already ended."))),
                OpState::Missing => Ok(Some(format!("There is no op {op}."))),
            }
        });
        match ended {
            Ok(None) => {
                tell!("{op} has ended");
                Ok(())
            }
            Ok(Some(reason)) => Err(Fatal::failure(reason)),
            Err(HubError::Refused) => Err(Fatal::failure(format!(
                "Only the identity that created op {op} can end it."
            ))),
            Err(error) => Err(Fatal::failure(hub_sentence(&error))),
        }
    }))
}
