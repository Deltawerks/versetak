//! What the user does at the terminal: stopping the program, and typing marks.

use std::future::Future;
use std::io;

use tokio::runtime::Runtime;
use tokio::sync::{mpsc, watch};

/// The one stop signal of a run; clones share it.
#[derive(Clone)]
pub struct Stop(watch::Sender<bool>);

impl Default for Stop {
    fn default() -> Stop {
        Stop::new()
    }
}

impl Stop {
    /// A signal that only [`Stop::now`] gives.
    pub fn new() -> Stop {
        Stop(watch::Sender::new(false))
    }

    /// Installs the Ctrl+C, Ctrl+Break and console-close handlers now and stops on the first of
    /// them, printing `message` to stderr if there is one. Later signals are swallowed, so that
    /// they cannot cut the ending short. A handler that cannot be installed is reported and
    /// never stops the run.
    pub fn on_signal(runtime: &Runtime, message: Option<&'static str>) -> Stop {
        use tokio::signal::windows;

        let stop = Stop::new();
        let _guard = runtime.enter();
        // Registering the Windows console handler happens here, synchronously, not on first poll.
        let mut ctrl_c = windows::ctrl_c()
            .map_err(|error| say!("cannot listen for Ctrl+C: {error}"))
            .ok();
        let mut ctrl_break = windows::ctrl_break()
            .map_err(|error| say!("cannot listen for Ctrl+Break: {error}"))
            .ok();
        let mut ctrl_close = windows::ctrl_close()
            .map_err(|error| say!("cannot listen for the console closing: {error}"))
            .ok();
        let signalled = stop.clone();
        runtime.spawn(async move {
            // Never ends: without a listener, Windows would kill the program on the next signal.
            loop {
                tokio::select! {
                    () = fired(ctrl_c.as_mut().map(|s| s.recv())) => {}
                    () = fired(ctrl_break.as_mut().map(|s| s.recv())) => {}
                    () = fired(ctrl_close.as_mut().map(|s| s.recv())) => {}
                }
                if signalled.0.send_replace(true) {
                    continue;
                }
                if let Some(message) = message {
                    say!("{message}");
                }
            }
        });
        stop
    }

    /// Stops the run.
    pub fn now(&self) {
        self.0.send_replace(true);
    }

    /// Whether the run is to stop.
    pub(crate) fn is_set(&self) -> bool {
        *self.0.borrow()
    }

    /// Resolves once the run is to stop.
    pub async fn wait(self) {
        // `self` holds a sender, so the channel cannot close while this waits.
        let _ = self.0.subscribe().wait_for(|stop| *stop).await;
    }
}

/// Resolves when the signal arrives; never, when there is no handler or it stops.
async fn fired(recv: Option<impl Future<Output = Option<()>>>) {
    if let Some(recv) = recv
        && recv.await.is_some()
    {
        return;
    }
    std::future::pending::<()>().await;
}

/// Reads marks from stdin on its own thread, so the live loop never waits on it. End of stdin
/// ends the marks, not the recording.
pub fn read_marks() -> mpsc::UnboundedReceiver<String> {
    let (tx, rx) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for line in io::stdin().lines() {
            let Ok(line) = line else { break };
            let text = line.trim();
            // Nobody listens any more: leave stdin to others.
            if tx.is_closed() || (!text.is_empty() && tx.send(text.to_owned()).is_err()) {
                break;
            }
        }
    });
    rx
}
