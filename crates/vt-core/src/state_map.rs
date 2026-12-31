//! Provisional up/down/dead rules.
//!
//! Kept alone so they can be replaced once a recording shows what the game sends.

use crate::input::GameEvent;
use crate::model::PlayerState;

/// The player's next state, by the first rule that matches, in priority order.
///
/// `health_at_down` is the health recorded when `Down` began; `None` means no
/// baseline yet, in which case a rising health cannot count as a revive.
pub(crate) fn next_state(
    prev: PlayerState,
    health_pct: Option<u8>,
    health_at_down: Option<u8>,
    events: &[GameEvent],
    incapacitated_notice: bool,
) -> PlayerState {
    let has = |e: GameEvent| events.contains(&e);

    if has(GameEvent::Dead) {
        return PlayerState::Dead;
    }
    if has(GameEvent::Respawn) || has(GameEvent::Spawn) {
        return PlayerState::Up;
    }
    // A delayed incapacitation notification or downed frame can follow
    // ActorDead. Only a new life (including a verified recovery) clears it.
    if prev == PlayerState::Dead {
        return PlayerState::Dead;
    }
    if has(GameEvent::Downed) || incapacitated_notice {
        return PlayerState::Down;
    }
    match (prev, health_pct, health_at_down) {
        (PlayerState::Up | PlayerState::Unknown, Some(0), _) => PlayerState::Down,
        // Revived: the game has no revive event.
        (PlayerState::Down, Some(now), Some(at_down)) if now > at_down => PlayerState::Up,
        (PlayerState::Unknown, Some(_), _) => PlayerState::Up,
        (prev, _, _) => prev,
    }
}
