//! An editable game: tags plus a tree of moves with variations, comments
//! and NAGs.

use std::borrow::Cow;

use sq_rules::{Move, Position};

use crate::reader::Visitor;
use crate::{decode_text, normalize_result, parse_san_lenient};

pub type NodeId = u32;

/// One node of the move tree. The root has no move; every other node holds
/// the move that leads to it. `children[0]` is the main continuation and
/// the rest are variations.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Node {
    pub mv: Option<Move>,
    pub parent: Option<NodeId>,
    pub children: Vec<NodeId>,
    pub nags: Vec<u8>,
    /// Comment written after the move.
    pub comment: Option<String>,
    /// Comment written before the move (common at the start of variations).
    pub pre_comment: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Game {
    pub tags: Vec<(String, String)>,
    nodes: Vec<Node>,
    start: Position,
    /// Problems met while reading (illegal moves are dropped together with
    /// the rest of their line).
    pub errors: Vec<String>,
}

impl Default for Game {
    fn default() -> Game {
        Game::new(Position::startpos())
    }
}

impl Game {
    pub const ROOT: NodeId = 0;

    pub fn new(start: Position) -> Game {
        Game {
            tags: Vec::new(),
            nodes: vec![Node::default()],
            start,
            errors: Vec::new(),
        }
    }

    pub fn start_position(&self) -> &Position {
        &self.start
    }

    pub fn tag(&self, name: &str) -> Option<&str> {
        self.tags
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }

    pub fn set_tag(&mut self, name: &str, value: impl Into<String>) {
        let value = value.into();
        match self.tags.iter_mut().find(|(n, _)| n == name) {
            Some(slot) => slot.1 = value,
            None => self.tags.push((name.to_owned(), value)),
        }
    }

    pub fn node(&self, id: NodeId) -> &Node {
        &self.nodes[id as usize]
    }

    pub fn node_mut(&mut self, id: NodeId) -> &mut Node {
        &mut self.nodes[id as usize]
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    /// Adds `mv` after `parent`, or returns the existing child with that move.
    /// The caller is responsible for the move being legal.
    pub fn add_move(&mut self, parent: NodeId, mv: Move) -> NodeId {
        if let Some(&existing) = self.nodes[parent as usize]
            .children
            .iter()
            .find(|&&c| self.nodes[c as usize].mv == Some(mv))
        {
            return existing;
        }
        self.add_child(parent, mv)
    }

    /// Adds `mv` after `parent` as a new node, even when the same move is
    /// already there: a variation that starts with the main move still has
    /// its own continuation, which must not become the main line.
    pub fn add_child(&mut self, parent: NodeId, mv: Move) -> NodeId {
        let id = self.nodes.len() as NodeId;
        self.nodes.push(Node {
            mv: Some(mv),
            parent: Some(parent),
            ..Node::default()
        });
        self.nodes[parent as usize].children.push(id);
        id
    }

    /// Node ids along the main line, excluding the root.
    pub fn mainline(&self) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut id = Game::ROOT;
        while let Some(&next) = self.nodes[id as usize].children.first() {
            out.push(next);
            id = next;
        }
        out
    }

    pub fn mainline_moves(&self) -> Vec<Move> {
        self.mainline()
            .into_iter()
            .filter_map(|id| self.nodes[id as usize].mv)
            .collect()
    }

    /// Whether the game has anything beyond a bare main line.
    pub fn has_annotations(&self) -> bool {
        self.nodes.iter().any(|n| {
            n.children.len() > 1
                || !n.nags.is_empty()
                || n.comment.is_some()
                || n.pre_comment.is_some()
        })
    }

    /// Moves from the root to `id`.
    pub fn path_to(&self, id: NodeId) -> Vec<Move> {
        let mut moves = Vec::new();
        let mut cur = id;
        while let Some(parent) = self.nodes[cur as usize].parent {
            moves.push(
                self.nodes[cur as usize]
                    .mv
                    .expect("non-root node has a move"),
            );
            cur = parent;
        }
        moves.reverse();
        moves
    }

    /// The position after the move at `id`.
    pub fn position_at(&self, id: NodeId) -> Position {
        let mut pos = self.start.clone();
        for m in self.path_to(id) {
            pos.play(m);
        }
        pos
    }

    /// Makes the variation containing `id` the main line at every branch
    /// point between it and the root.
    pub fn promote_to_mainline(&mut self, id: NodeId) {
        let mut cur = id;
        while let Some(parent) = self.nodes[cur as usize].parent {
            let siblings = &mut self.nodes[parent as usize].children;
            if let Some(i) = siblings.iter().position(|&c| c == cur) {
                let c = siblings.remove(i);
                siblings.insert(0, c);
            }
            cur = parent;
        }
    }

    /// Removes `id` and everything after it. Node ids of removed nodes are
    /// left unused rather than reassigned.
    pub fn delete_from(&mut self, id: NodeId) {
        if let Some(parent) = self.nodes[id as usize].parent {
            self.nodes[parent as usize].children.retain(|&c| c != id);
        }
        let mut stack = vec![id];
        while let Some(n) = stack.pop() {
            let node = &mut self.nodes[n as usize];
            stack.append(&mut node.children);
            *node = Node::default();
        }
    }
}

/// Builds [`Game`]s from a [`Reader`](crate::Reader).
pub struct GameBuilder {
    game: Game,
    current: NodeId,
    pos: Position,
    /// Position before the current node's move; `None` straight after a
    /// variation opens, before its first move.
    prev: Option<Position>,
    stack: Vec<Frame>,
    dead: bool,
    pending_comment: Option<String>,
    started_movetext: bool,
}

struct Frame {
    current: NodeId,
    pos: Position,
    prev: Option<Position>,
    dead: bool,
}

impl Default for GameBuilder {
    fn default() -> Self {
        GameBuilder::new()
    }
}

impl GameBuilder {
    pub fn new() -> GameBuilder {
        GameBuilder {
            game: Game::default(),
            current: Game::ROOT,
            pos: Position::startpos(),
            prev: None,
            stack: Vec::new(),
            dead: false,
            pending_comment: None,
            started_movetext: false,
        }
    }

    fn add_comment(slot: &mut Option<String>, text: &str) {
        match slot {
            Some(existing) => {
                existing.push(' ');
                existing.push_str(text);
            }
            None => *slot = Some(text.to_owned()),
        }
    }
}

fn text(bytes: &[u8]) -> String {
    decode_text(bytes).into_owned()
}

impl<'a> Visitor<'a> for GameBuilder {
    type Output = Game;

    fn begin_game(&mut self) {
        *self = GameBuilder::new();
    }

    fn tag(&mut self, name: &'a [u8], value: Cow<'a, [u8]>) {
        let mut value = text(&value);
        if name == b"Result"
            && let Some(result) = normalize_result(&value)
        {
            value = result.to_owned();
        }
        self.game.tags.push((text(name), value));
    }

    fn begin_movetext(&mut self) -> bool {
        self.started_movetext = true;
        let fen = self.game.tag("FEN").map(str::to_owned);
        let variant = self.game.tag("Variant").map(str::to_ascii_lowercase);
        let mut start = match fen {
            Some(fen) => match Position::from_fen(&fen) {
                Ok(p) => p,
                Err(e) => {
                    self.game.errors.push(format!("bad FEN tag: {e}"));
                    self.dead = true;
                    Position::startpos()
                }
            },
            None => Position::startpos(),
        };
        if variant.is_some_and(|v| v.contains("960") || v.contains("fischer")) {
            start.set_chess960(true);
        }
        self.game.start = start.clone();
        self.pos = start;
        true
    }

    fn san(&mut self, san: &'a [u8]) {
        if self.dead {
            return;
        }
        match parse_san_lenient(&self.pos, san) {
            Ok(m) => {
                let next = self.pos.after(m);
                let opens_variation = self.prev.is_none() && !self.stack.is_empty();
                self.prev = Some(std::mem::replace(&mut self.pos, next));
                self.current = if opens_variation {
                    self.game.add_child(self.current, m)
                } else {
                    self.game.add_move(self.current, m)
                };
                if let Some(c) = self.pending_comment.take() {
                    let node = self.game.node_mut(self.current);
                    GameBuilder::add_comment(&mut node.pre_comment, &c);
                }
            }
            Err(e) => {
                self.game.errors.push(format!(
                    "{} {} after {} plies",
                    e,
                    decode_text(san),
                    self.game.path_to(self.current).len()
                ));
                self.dead = true;
            }
        }
    }

    fn null_move(&mut self) {
        // The tree stores real moves only; a null move ends the line.
        if !self.dead {
            self.game.errors.push("null move".to_owned());
            self.dead = true;
        }
    }

    fn nag(&mut self, nag: u8) {
        if !self.dead && self.current != Game::ROOT {
            self.game.node_mut(self.current).nags.push(nag);
        }
    }

    fn comment(&mut self, comment: &'a [u8]) {
        if self.dead || comment.is_empty() {
            return;
        }
        let c = text(comment);
        if self.current == Game::ROOT || self.prev.is_none() {
            GameBuilder::add_comment(&mut self.pending_comment, &c);
        } else {
            let node = self.game.node_mut(self.current);
            GameBuilder::add_comment(&mut node.comment, &c);
        }
    }

    fn begin_variation(&mut self) -> bool {
        if self.dead || self.current == Game::ROOT {
            return false;
        }
        let Some(prev) = self.prev.clone() else {
            return false;
        };
        let parent = self
            .game
            .node(self.current)
            .parent
            .expect("non-root has parent");
        self.stack.push(Frame {
            current: self.current,
            pos: std::mem::replace(&mut self.pos, prev),
            prev: self.prev.take(),
            dead: self.dead,
        });
        self.current = parent;
        self.pending_comment = None;
        true
    }

    fn end_variation(&mut self) {
        if let Some(frame) = self.stack.pop() {
            self.current = frame.current;
            self.pos = frame.pos;
            self.prev = frame.prev;
            self.dead = frame.dead;
            self.pending_comment = None;
        }
    }

    fn result(&mut self, result: &'a [u8]) {
        // The Result tag wins, unless it is missing or says nothing ("*",
        // "?") and the movetext gives an actual result.
        let Some(found) = normalize_result(&decode_text(result)) else {
            return;
        };
        let tagged = self.game.tag("Result").and_then(normalize_result);
        if tagged.is_none() || (tagged == Some("*") && found != "*") {
            self.game.set_tag("Result", found);
        }
    }

    fn end_game(&mut self) -> Game {
        if let Some(c) = self.pending_comment.take() {
            // A comment with no move after it (e.g. before the result).
            let node = self.game.node_mut(self.current);
            GameBuilder::add_comment(&mut node.comment, &c);
        }
        std::mem::take(&mut self.game)
    }
}
