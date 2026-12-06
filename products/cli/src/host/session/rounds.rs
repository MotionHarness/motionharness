//! Per-project working rounds, kept by the daemon across session restarts.
//!
//! A round lasts while the project sees commands or Studio activity. It ends
//! after one Studio retention period without either, so a user who returns
//! later gets Studio opened and its link reported once more, while a tab the
//! user closed during the round is not reopened by later edits.
use std::{collections::HashMap, path::{Path, PathBuf}};

const ROUND_GAP_MS: u64 = super::super::studio::SESSION_RETENTION.as_millis() as u64;

#[derive(Default)]
pub(super) struct Rounds {
    projects: HashMap<PathBuf, Round>,
}
#[derive(Default)]
struct Round {
    last: u64,
    /// Studio was opened, reused or explicitly requested in this round.
    opened: bool,
    /// The caller received the Studio link in this round.
    announced: bool,
}
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Visit {
    pub open: bool,
    pub announce: bool,
}
impl Rounds {
    /// Record activity at `time`. `studio_seen` is the session's latest Studio
    /// heartbeat, so a long viewing session without commands continues the round.
    pub(super) fn visit(&mut self, root: &Path, time: u64, studio_seen: Option<u64>, auto_open: bool, announce: bool) -> Visit {
        self.projects.retain(|path, round| path == root || time.saturating_sub(round.last) < ROUND_GAP_MS);
        let round = self.projects.entry(root.to_owned()).or_default();
        let last = round.last.max(studio_seen.unwrap_or(0));
        if time.saturating_sub(last) >= ROUND_GAP_MS { *round = Round::default(); }
        round.last = time;
        Visit {
            open: auto_open && !std::mem::replace(&mut round.opened, true),
            announce: announce && !std::mem::replace(&mut round.announced, true),
        }
    }
    /// An explicit open counts as this round's Studio opening.
    pub(super) fn opened(&mut self, root: &Path, time: u64) {
        let round = self.projects.entry(root.to_owned()).or_default();
        round.last = round.last.max(time);
        round.opened = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const START: u64 = 1_000_000;

    #[test]
    fn a_round_opens_and_announces_once_across_session_restarts() {
        let mut rounds = Rounds::default();
        let root = Path::new("/work/a");
        assert_eq!(rounds.visit(root, START, None, true, true), Visit { open: true, announce: true });
        // A recreated session has no Studio heartbeat, yet the round continues.
        assert_eq!(rounds.visit(root, START + 1_000, None, true, true), Visit { open: false, announce: false });
        assert_eq!(rounds.visit(root, START + ROUND_GAP_MS - 1 + 1_000, None, true, true), Visit { open: false, announce: false });
    }

    #[test]
    fn background_commands_announce_without_consuming_the_opening() {
        let mut rounds = Rounds::default();
        let root = Path::new("/work/a");
        assert_eq!(rounds.visit(root, START, None, false, true), Visit { open: false, announce: true });
        assert_eq!(rounds.visit(root, START + 1, None, true, true), Visit { open: true, announce: false });
        // Requests that cannot show a link do not consume the announcement.
        let other = Path::new("/work/b");
        assert_eq!(rounds.visit(other, START, None, false, false), Visit { open: false, announce: false });
        assert_eq!(rounds.visit(other, START + 1, None, false, true), Visit { open: false, announce: true });
    }

    #[test]
    fn a_quiet_gap_starts_a_new_round_unless_studio_stayed_active() {
        let mut rounds = Rounds::default();
        let root = Path::new("/work/a");
        rounds.visit(root, START, None, true, true);
        let later = START + ROUND_GAP_MS;
        assert_eq!(rounds.visit(root, later, None, true, true), Visit { open: true, announce: true });
        // The user kept watching Studio; closing it then editing stays in the round.
        let watched = later + 2 * ROUND_GAP_MS;
        assert_eq!(rounds.visit(root, watched + 1_000, Some(watched), true, true), Visit { open: false, announce: false });
    }

    #[test]
    fn explicit_opening_suppresses_automatic_opening_in_the_round() {
        let mut rounds = Rounds::default();
        let root = Path::new("/work/a");
        rounds.opened(root, START);
        assert_eq!(rounds.visit(root, START + 1, None, true, true), Visit { open: false, announce: true });
    }

    #[test]
    fn finished_rounds_of_other_projects_are_forgotten() {
        let mut rounds = Rounds::default();
        rounds.visit(Path::new("/work/a"), START, None, true, true);
        rounds.visit(Path::new("/work/b"), START + ROUND_GAP_MS, None, true, true);
        assert_eq!(rounds.projects.len(), 1);
    }
}
