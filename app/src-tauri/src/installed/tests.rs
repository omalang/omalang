//! No system credential backend, real profiles or HTTPS in this suite.
use super::*;
use ring::signature::{ UnparsedPublicKey, ECDSA_P256_SHA256_FIXED };
use std::cell::RefCell;

const ACCOUNT: &str = "10000000-0000-4000-8000-000000000001";
const DEVICE: &str = "20000000-0000-4000-8000-000000000002";
const NOW: &str = "2026-01-01T00:00:00.000Z";
const UNTIL: &str = "2026-01-01T00:15:00.000Z";

#[derive(Default)]
struct FakeVault {
    meta: Option<Meta>, slots: [Option<store::Bytes>; 2], locked: bool, no_lock: bool,
    fail_before: Option<Mode>, fail_after: Option<Mode>, writes: usize,
    hide_during_read: Option<Arc<Mutex<Gate>>>,
}
impl Vault for FakeVault {
    fn held(&self) -> bool { !self.no_lock }
    fn load(&self) -> Result<Meta> { Ok(self.meta.clone().unwrap_or_else(Meta::erased)) }
    fn commit(&mut self, m: &Meta) -> Result<()> {
        assert!(self.held());
        if self.fail_before == Some(m.mode) { self.fail_before = None; return Err(fail("storage")) }
        self.writes += 1;
        self.meta = Some(m.clone());
        if self.fail_after == Some(m.mode) { self.fail_after = None; return Err(fail("storage")) }
        Ok(())
    }

    fn read(&self, i: usize, _: Option<Instant>) -> Result<store::Bytes> {
        assert!(self.held());
        if self.locked { return Err(fail("locked")) }
        if let Some(gate) = &self.hide_during_read {
            let mut gate = gate.lock().unwrap();
            gate.window_state(false, WindowState::empty());
            gate.window_state(true, WindowState::empty());
        }
        self.slots[i].clone().ok_or_else(|| fail("proof-failed"))
    }

    fn write(&mut self, i: usize, b: &[u8]) -> Result<()> {
        assert!(self.held());
        if self.locked { return Err(fail("locked")) }
        self.slots[i] = Some(Zeroizing::new(b.to_vec()));
        Ok(())
    }

    fn remove(&mut self, i: usize) {
        assert!(self.held());
        if !self.locked { self.slots[i] = None }
    }
}

#[derive(Default)]
struct FakeService {
    rotations: usize, current: String, previous: Option<(String, String)>, attempts: Vec<(String, String)>,
    paused: bool, drops: usize, lost_claim: bool, lost_probe: bool, offline: bool,
    disconnects: usize, access: u8, ended: bool, data: usize, denied: bool, expired: bool,
    waits: RefCell<Vec<u64>>, fence: Option<Arc<Mutex<Gate>>>,
}
impl FakeService {
    fn lease(&mut self, op: &str) -> Result<(u16, Value)> {
        self.access += 1;
        Ok((200, json!({ "v": 1, "op": op, "device": DEVICE, "account": ACCOUNT, "last": NOW,
            "until": UNTIL, "access": B64.encode([self.access; 32]), "accountHint": "a…b@example.invalid" })))
    }
}
impl Service for FakeService {
    fn wait(&self, n: u64) { self.waits.borrow_mut().push(n) }
    fn send(&mut self, op: &Op<'_>, access: Option<&str>) -> Result<(u16, Value)> {
        if matches!(op, Op::Disconnect { .. }) { self.disconnects += 1; }
        if let Some(gate) = self.fence.take() { gate.lock().unwrap().barred = true }
        if self.offline { return Err(fail("offline")) }
        if self.paused { return Ok((503, json!({ "v": 1, "error": "paused" }))) }
        if matches!(op, Op::Push { .. } | Op::Pull { .. } | Op::Disconnect { .. }) {
            assert!(access == Some(B64.encode([self.access; 32]).as_str()), "stale bearer");
            if self.denied { return Ok((403, json!({ "v": 1, "error": "unavailable" }))) }
            if self.expired { self.expired = false; return Ok((401, json!({ "v": 1, "error": "access-ended" }))) }
            self.previous = None;
            self.data += 1;
        } else { assert!(access.is_none()) }
        match op {
            Op::Start { verifier } => {
                assert!(hex(verifier, 64));
                Ok((200, json!({ "v": 1, "op": "start", "request": DEVICE, "code": "0123AZXY", "serverNow": NOW, "expires": "2026-01-01T00:30:00.000Z" })))
            }
            Op::Collect { claim: false, .. } => {
                if self.lost_probe { return Err(ambiguous()) }
                Ok((202, json!({ "v": 1, "op": "collect", "step": "collection", "serverNow": NOW, "expires": "2026-01-01T00:10:00.000Z" })))
            }
            Op::Collect { claim: true, public, .. } => {
                self.current = public.to_string();
                let result = self.lease("collect");
                if self.lost_claim { return Err(ambiguous()) }
                result
            }
            Op::Renew { device, public, next, proof } => {
                let bytes = B64.decode(public).unwrap();
                let message = format!("omalang-installed-v1\nrenew\n{device}\n{public}\n{next}");
                assert!(UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, bytes).verify(message.as_bytes(), &B64.decode(proof).unwrap()).is_ok());
                let transition = (public.to_string(), next.to_string());
                self.attempts.push(transition.clone());
                if *public == self.current {
                    self.rotations += 1;
                    self.current = next.to_string();
                    self.previous = Some(transition);
                } else if self.previous.as_ref() != Some(&transition) {
                    self.ended = true;
                    return Ok((401, json!({ "v": 1, "error": "proof-failed" })))
                }
                let result = self.lease("renew");
                if self.drops>0 { self.drops -= 1; return Err(ambiguous()) }
                result
            }
            Op::Pull { after, .. } => Ok((200, json!({ "v": 1, "op": "pull", "account": ACCOUNT, "device": DEVICE, "last": NOW, "rows": [], "through": after, "more": false }))),
            Op::Push { events, .. } => Ok((200, json!({ "v": 1, "op": "push", "account": ACCOUNT, "device": DEVICE, "last": NOW, "inserted": events.len() }))),
            Op::Disconnect { .. } => { self.ended = true; Ok((200, json!({ "v": 1, "op": "disconnect", "ended": true }))) }
        }
    }
}

type TestWorker = Worker<FakeVault, FakeService>;
fn fresh(vault: FakeVault, service: FakeService) -> TestWorker {
    Worker::new(vault, service, Arc::new(Mutex::new(Gate::default())))
}

fn restart(w: TestWorker) -> TestWorker { fresh(w.keys.vault, w.service) }
fn call<V: Vault>(w: &mut Worker<V, FakeService>, mut request: Value) -> Value {
    request["v"] = json!(1);
    if request["action"] != "status" && request.get("generation").is_none() { request["generation"] = json!(w.generation) }
    if one(text(&request, "action"), "push pull resume") {
        request["device"] = json!(DEVICE);
        request["account"] = json!(ACCOUNT);
    }
    let Ok(req) = decode(&json!({ "request": request })) else { panic!("invalid test request") };
    let admitted = w.gate.lock().unwrap().admit(&req);
    if let Err(e) = admitted { return e.reply() }
    w.run(&req)
}

fn action<V: Vault>(w: &mut Worker<V, FakeService>, name: &str) -> Value { call(w, json!({ "action": name })) }
fn probe<V: Vault>(w: &mut Worker<V, FakeService>, claim: bool) -> Value { call(w, json!({ "action": "poll", "claim": claim })) }
fn pull<V: Vault>(w: &mut Worker<V, FakeService>) -> Value { call(w, json!({ "action": "pull", "after": "9223372036854775807" })) }
fn pair<V: Vault>(w: &mut Worker<V, FakeService>) {
    assert_eq!(action(w, "start")["value"]["step"], "approval");
    assert_eq!(probe(w, true)["error"], "forbidden");
    let waiting = probe(w, false);
    assert_eq!(waiting["value"]["step"], "collection");
    assert!(waiting["value"]["code"].is_null());
    assert_eq!(probe(w, true)["value"]["phase"], "connected");
}

fn owner() -> TestWorker {
    let mut w = fresh(FakeVault::default(), FakeService::default());
    pair(&mut w);
    w
}

fn reset() -> Value {
    json!({ "device": "source_1", "id": "ABCDEFGHJKMNPQRSTVWXYZABCD", "ts": NOW, "type": "progress_reset", "lang": "fi" })
}

#[test]
fn actions_and_generation() {
    let mut w = owner();
    let g = w.generation.clone();
    assert_eq!(action(&mut w, "exclusive")["value"]["held"], true);
    assert_eq!(action(&mut w, "resume")["value"]["accountHint"], "a…b@example.invalid");
    assert_eq!(action(&mut w, "cancel")["error"], "forbidden");
    let pushed = call(&mut w, json!({ "action": "push", "source": "source_1", "events": [reset()] }));
    assert!(exact(&pushed["value"], "account device generation inserted last"));
    assert_eq!(pushed["value"]["generation"], g);
    assert_eq!(pushed["value"]["inserted"], 1);
    w.service.expired = true;
    let pulled = pull(&mut w);
    assert!(exact(&pulled["value"], "account device generation rows through more last"));
    assert_eq!(pulled["value"]["generation"], g);
    assert_eq!(pulled["value"]["through"], "9223372036854775807");
    assert_eq!(w.service.attempts.len(), 1);
    assert_eq!(w.generation, g);
    assert_eq!(action(&mut w, "signOut")["value"]["phase"], "guest");
    assert!(w.service.ended);
    assert_eq!(call(&mut w, json!({ "action": "start", "generation": g }))["error"], "changed");
}

#[test]
fn pending_probe_cancel_and_ambiguous_collection() {
    let mut w = fresh(FakeVault::default(), FakeService::default());
    action(&mut w, "start");
    w.service.lost_probe = true;
    assert_eq!(probe(&mut w, false)["error"], "retry");
    assert!(w.pending.is_some());
    w.service.lost_probe = false;
    w.service.paused = true;
    assert_eq!(probe(&mut w, false)["error"], "paused");
    assert_eq!(action(&mut w, "cancel")["value"]["phase"], "guest");
    w.service.paused = false;
    action(&mut w, "start");
    probe(&mut w, false);
    w.service.lost_claim = true;
    assert_eq!(probe(&mut w, true)["error"], "retry");
    assert_eq!(w.phase, "guest");
    assert!(w.keys.vault.slots.iter().all(Option::is_none));
    action(&mut w, "start");
    let w = restart(w);
    assert_eq!(w.phase, "guest");
    assert!(w.pending.is_none() && w.keys.vault.slots.iter().all(Option::is_none));
}

#[test]
fn cold_pull_recovers_dropped_replies_then_closes_replay() {
    for drops in [1, 2, 3] {
        let mut w = restart(owner());
        assert_eq!(w.phase, "offline");
        assert!(w.snapshot()["accountHint"].is_null());
        w.service.drops = drops;
        let result = pull(&mut w);
        if drops == 3 {
            assert_eq!(result["error"], "retry");
            assert!(w.meta.mode == Mode::Rotating && w.access.is_none());
            assert_eq!(w.service.data, 0);
            w = restart(w);
            assert_eq!(pull(&mut w)["ok"], true);
        } else { assert_eq!(result["ok"], true) }
        assert_eq!(w.service.waits.borrow().as_slice(), &[1, 3][..drops.min(2)]);
        assert_eq!(w.service.attempts.len(), drops+1);
        assert!(w.service.attempts.iter().all(|p|p == &w.service.attempts[0]));
        assert!(w.service.previous.is_none());
        assert_eq!(w.service.data, 1);
    }
}
#[test]
fn old_pair_after_first_data_is_spent() {
    let mut w = restart(owner());
    w.service.drops = 3;
    pull(&mut w);
    let spent = w.meta.clone();
    let old = w.keys.vault.slots.clone();
    assert_eq!(pull(&mut w)["ok"], true);
    w.keys.vault.meta = Some(spent);
    w.keys.vault.slots = old;
    let mut w = restart(w);
    assert_eq!(pull(&mut w)["error"], "proof-failed");
    assert_eq!(w.phase, "disconnected");
    assert!(w.service.ended && w.hint.is_none());
}
#[test]
fn crash_at_each_rotation_write() {
    for mode in [Mode::Rotating, Mode::Ready] {
        for after in [false, true] {
            let mut w = restart(owner());
            if after { w.keys.vault.fail_after = Some(mode) } else { w.keys.vault.fail_before = Some(mode) }
            assert_eq!(pull(&mut w)["error"], "storage");
            assert!(w.access.is_none());
            assert_eq!(w.service.data, 0);
            let mut w = restart(w);
            assert_eq!(pull(&mut w)["ok"], true);
            if mode == Mode::Rotating { assert_eq!(w.service.attempts.len(), 1) }
            else if after { assert!(w.service.attempts[0].1 == w.service.attempts[1].0) }
            else { assert!(w.service.attempts[0] == w.service.attempts[1]) }
            assert!(w.keys.vault.slots[1-w.meta.slot].is_none());
        }
    }
}
#[test]
fn paused_pair_survives_and_withdrawal_keeps_identity() {
    let mut w = restart(owner());
    w.service.paused = true;
    assert_eq!(pull(&mut w)["error"], "paused");
    assert!(w.meta.mode == Mode::Rotating);
    let next = public(&w.keys.get(1-w.meta.slot).ok().unwrap());
    let mut w = restart(w);
    w.service.paused = false;
    action(&mut w, "resume");
    assert!(next == w.service.current);
    w.service.denied = true;
    assert_eq!(pull(&mut w)["error"], "unavailable");
    assert_eq!(w.snapshot()["account"], ACCOUNT);
    assert_eq!(restart(w).phase, "disconnected");
}
#[test]
fn locked_missing_erased_and_unconfirmed_signout() {
    let mut w = owner();
    w.keys.vault.locked = true;
    let mut w = restart(w);
    assert_eq!(w.phase, "locked");
    assert!(w.snapshot()["account"].is_null());
    assert_eq!(action(&mut w, "status")["value"]["phase"], "locked");
    w.keys.vault.locked = false;
    assert_eq!(action(&mut w, "status")["value"]["phase"], "offline");
    pull(&mut w);
    w.service.offline = true;
    w.keys.vault.locked = true;
    assert_eq!(action(&mut w, "signOut")["value"]["notice"], "remote");
    assert!(w.keys.vault.meta.as_ref().unwrap().mode == Mode::Erased);
    w.keys.vault.locked = false;
    let w = restart(w);
    assert_eq!(w.phase, "guest");
    assert!(w.keys.vault.slots.iter().all(Option::is_none));
    for raw in [None, Some(Zeroizing::new(Vec::new()))] {
        let mut w = owner();
        w.keys.vault.slots[0] = raw;
        let w = restart(w);
        assert_eq!(w.phase, "disconnected");
        assert_eq!(w.notice, Some("proof-failed"));
    }
}
#[test]
fn memory_fallback_and_exclusion() {
    for no_lock in [true, false] {
        let mut w = fresh(FakeVault { locked: true, no_lock, ..Default::default() }, FakeService::default());
        pair(&mut w);
        assert_eq!(w.snapshot()["store"], "memory");
        assert_eq!(w.keys.vault.writes, 0);
        assert_eq!(restart(w).phase, "guest");
    }
    let mut w = owner();
    w.keys.vault.no_lock = true;
    assert_eq!(restart(w).phase, "locked");
}
#[test]
fn immediate_fence_discards_completion() {
    let mut w = fresh(FakeVault::default(), FakeService::default());
    action(&mut w, "start");
    probe(&mut w, false);
    w.service.fence = Some(w.gate.clone());
    assert_eq!(probe(&mut w, true)["error"], "changed");
    assert!(w.access.is_none() && w.keys.vault.meta.as_ref().unwrap().mode == Mode::Erased);
    let cancel = Request::Cancel { generation: w.generation.clone() };
    assert_eq!(w.run(&cancel)["value"]["phase"], "guest");
}
#[test]
fn strict_boundaries() {
    let id = "com.omalang.app";
    let good = Url::parse("polku://localhost/").unwrap();
    assert!(authorized(id, "main", "main", &good, true));
    assert!(!authorized(id, "main", "main", &good, false));
    assert!(!authorized(id, "other", "main", &good, true));
    assert!(!authorized(id, "main", "other", &good, true));
    for bad in ["https://localhost/", "polku://localhost:123/", "polku://u@localhost/", "polku://example.invalid/"] {
        assert!(!authorized(id, "main", "main", &Url::parse(bad).unwrap(), true))
    }
    for bad in [json!({ "request": { "v": 1, "action": "status", "url": "x" } }), json!({ "request": { "action": "status", "v": 1.0 } }), json!({ "request": { "v": 1, "action": "poll", "generation": ACCOUNT, "claim": null } })] {
        assert!(decode(&bad).is_err())
    }
    assert!(transport::parse(br#"{"a":[{"a":1,"\u0061":2}]}"#).is_err());
    assert!(transport::parse(br#"{}{}"#).is_err());
    assert!(transport::parse(&[255]).is_err());
    assert!(!transport::hint("full@example.invalid"));
    assert!(!transport::hint("a…b@Host.invalid"));
    assert!(transport::hint("…@example.invalid"));
    assert_eq!(millis("1970-01-01T00:00:00.000Z"), Some(0));
    assert!(millis("2026-02-29T00:00:00.000Z").is_none());
    assert!(cursor("01").is_none() && cursor("9223372036854775808").is_none());
    let mut e = reset();
    assert!(batch("source_1", &[e.clone(), e.clone()]).is_err());
    e["clock_offset_days"] = json!(2);
    assert!(batch("source_1", &[e]).is_err());
}
#[test]
fn private_profile_lock_and_metadata() {
    let root = std::env::temp_dir().join(generation());
    let mut first = store::Store::with_pipe(Arc::new(profile_lock::Profile::open(&root).unwrap()), || false, FakePipe::default());
    assert!(first.held());
    assert!(matches!(profile_lock::Profile::open(&root), Err("busy")));
    assert!(first.commit(&Meta::erased()).is_ok());
    assert!(first.load().is_ok_and(|m|m == Meta::erased()));
    drop(first);
    let lock = root.join("installed/installed.lock");
    std::fs::remove_file(&lock).unwrap();
    std::os::unix::fs::symlink("installed-v1.json", lock).unwrap();
    assert!(profile_lock::Profile::open(&root).is_err());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn denial_is_reserved_and_survives_write_failures() {
    let mut w = owner();
    {
        let mut gate = w.gate.lock().unwrap();
        gate.queued = 15;
        assert!(gate.admit(&Request::Status {}).is_err());
        assert!(gate.admit(&Request::SignOut { generation: w.generation.clone() }).is_ok());
        gate.queued = 0;
    }
    w.keys.vault.fail_before = Some(Mode::Erased);
    let req = Request::SignOut { generation: w.generation.clone() };
    assert_eq!(w.run(&req)["error"], "storage");
    assert!(w.access.is_none() && w.hint.is_none());
    assert_eq!(action(&mut w, "status")["value"]["phase"], "guest");
    assert!(w.keys.vault.meta.as_ref().unwrap().mode == Mode::Erased);
}

#[test]
fn budget_index_and_hint_are_checked_before_publishing() {
    let events = [reset()];
    let op = Op::Push { device: DEVICE, source: "source_1", events: &events };
    let err = |status, v|transport::validate(&op, status, v).err().unwrap().reply();
    assert_eq!(err(422, json!({ "v": 1, "error": "unsupported", "index": 1 }))["error"], "retry");
    assert_eq!(err(422, json!({ "v": 1, "error": "invalid-event", "index": 0 }))["index"], 0);
    assert_eq!(err(429, json!({ "v": 1, "error": "budget", "serverNow": NOW, "resetAt": UNTIL }))["resetAt"], UNTIL);
    assert_eq!(err(403, json!({ "v": 1, "error": "unavailable", "extra": false }))["error"], "retry");
    let mut fake = FakeService::default();
    let (_, mut v) = fake.lease("collect").ok().unwrap();
    let claim = Op::Collect { request: DEVICE, secret: "", public: "", claim: true };
    v["accountHint"] = json!("owner@example.invalid");
    assert!(transport::validate(&claim, 200, v).is_err());
}

#[test]
fn foreground_requires_another_probe_and_failed_ready_does_not_bind() {
    let mut w = fresh(FakeVault::default(), FakeService::default());
    action(&mut w, "start");
    probe(&mut w, false);
    w.gate.lock().unwrap().visibility_epoch += 1;
    assert_eq!(probe(&mut w, true)["error"], "forbidden");
    probe(&mut w, false);
    w.keys.vault.fail_before = Some(Mode::Ready);
    assert_eq!(probe(&mut w, true)["error"], "storage");
    assert_eq!(w.phase, "guest");
    assert!(w.access.is_none() && w.hint.is_none());
    assert_eq!(restart(w).phase, "guest");
}

#[test]
fn visible_polls_survive_focus_loss_before_probe_and_claim() {
    let mut w = fresh(FakeVault::default(), FakeService::default());
    action(&mut w, "start");
    let gate = w.gate.clone();
    gate.lock().unwrap().window_state(true, WindowState::FOCUSED);
    gate.lock().unwrap().window_state(true, WindowState::empty());
    assert_eq!(probe(&mut w, false)["value"]["step"], "collection");
    gate.lock().unwrap().window_state(true, WindowState::FOCUSED);
    gate.lock().unwrap().window_state(true, WindowState::empty());
    assert_eq!(probe(&mut w, true)["value"]["phase"], "connected");
}

#[test]
fn hidden_or_minimized_blocks_even_non_consuming_probes() {
    for (visible, state) in [
        (false, WindowState::empty()),
        (true, WindowState::ICONIFIED),
        (true, WindowState::WITHDRAWN),
    ] {
        let mut w = fresh(FakeVault::default(), FakeService::default());
        action(&mut w, "start");
        w.gate.lock().unwrap().window_state(visible, state);
        // claim=false isolates the background guard from the claim epoch check.
        assert_eq!(probe(&mut w, false)["error"], "forbidden");
        assert_eq!(w.snapshot()["step"], "approval");
        assert_eq!(probe(&mut w, true)["error"], "forbidden");
    }
}

#[test]
fn hide_then_show_invalidates_an_approved_probe_even_without_hidden_ipc() {
    let mut w = fresh(FakeVault::default(), FakeService::default());
    action(&mut w, "start");
    assert_eq!(probe(&mut w, false)["value"]["step"], "collection");
    w.gate.lock().unwrap().window_state(false, WindowState::empty());
    w.gate.lock().unwrap().window_state(true, WindowState::empty());
    assert_eq!(probe(&mut w, true)["error"], "forbidden");
    assert_eq!(probe(&mut w, false)["value"]["step"], "collection");
    assert_eq!(probe(&mut w, true)["value"]["phase"], "connected");
}

#[test]
fn hiding_during_key_read_stops_the_claim() {
    let mut w = fresh(FakeVault::default(), FakeService::default());
    action(&mut w, "start");
    assert_eq!(probe(&mut w, false)["value"]["step"], "collection");
    w.keys.vault.hide_during_read = Some(w.gate.clone());
    assert_eq!(probe(&mut w, true)["error"], "forbidden");
    assert_eq!(w.service.access, 0);
    w.keys.vault.hide_during_read = None;
    assert_eq!(probe(&mut w, true)["error"], "forbidden");
    assert_eq!(probe(&mut w, false)["value"]["step"], "collection");
    assert_eq!(probe(&mut w, true)["value"]["phase"], "connected");
}

// handler.ts at acb3a9bfc1: push validation 430–450, frozen types 469–500,
// per-type validators 501–1384 and dispatch 1386–1535. For each type the
// first object is accepted. Overlaying the second yields invalid-event[0].
const LEARNING_CASES: &str = r#"[
  ["setting_changed", {"payload":{"key":"language","value":"fi"}}, {"payload":{"key":"language","value":false}}],
  ["review", {"concept":"item","mode":"typed","rating":4}, {"rating":0}],
  ["attempt", {"concept":"item","payload":{"context":"learn","mode":"typed","outcome":"correct","hidden_variant":"Ä"}},
    {"payload":{"context":"learn","mode":"mc_fwd","outcome":"correct","hidden_variant":"Ä"}}],
  ["set_relevance", {"payload":{"theme":"t","lesson":"l","r":0.5}}, {"payload":{"theme":"t","lesson":"l","r":"1"}}],
  ["set_personal_adjustment", {"payload":{"lesson":"l","u":-2}}, {"payload":{"lesson":"l","u":3}}],
  ["mark_known", {"concept":"item"}, {"concept":""}],
  ["mark_unknown", {"concept":"item"}, {"concept":42}],
  ["report_error", {"concept":"item","kind":"other","card":{"target":"fixture","syns":[]}}, {"route":"/private"}],
  ["report_retract", {"concept":"item"}, {"concept":"reader:private:1"}],
  ["custom_add", {"concept":"item","source":"reader"}, {"source":"other"}],
  ["custom_remove", {"concept":"item"}, {"source":"reader"}],
  ["progress_reset", {"lang":"sv"}, {"lang":null}],
  ["grammar_lesson_completed", {"lang":"fi","lesson_id":"lesson"}, {"lesson_id":"-"}],
  ["grammar_step_completed", {
    "lang":"fi","session_id":"s","lesson_id":"lesson","lesson_revision":"r","concept_id":"fi-fixture",
    "step_id":"step","step_index":17,"facet_ids":[],"example_sentence_ids":[],"completed_at":"2026-01-01T00:00:00.000Z"
  }, {"step_index":18}],
  ["grammar_attempt", {
    "lang":"fi","session_id":"s","presentation_id":"p","exercise_instance_id":"gex_0123456789abcdef",
    "sentence_id":"fi-gram-0123456789ab","sentence_revision_id":"srev_fixture","concept_ids":["fi-fixture"],
    "facet_ids":[],"answer_mode":"typed","outcome":"correct","first_attempt":true,"assisted":false,
    "explanation_opened":false,"retry_count":0,"response_ms":100,"attempted_at":"2026-01-01T00:00:00.000Z"
  }, {"retry_count":11}],
  ["grammar_lesson_completed_v2", {
    "lang":"fi","session_id":"s","lesson_id":"lesson","lesson_revision":"r","primary_concept_id":"fi-fixture",
    "covered_facets":["part"],"completed_at":"2026-01-01T00:00:00.000Z","coverage_transition_id":"coverage",
    "base_concept_state_revision":0
  }, {"covered_facets":[]}],
  ["grammar_concept_review_completed", {
    "lang":"fi","concept_id":"fi-fixture","source":"batch","transition_id":"transition","base_concept_state_revision":0,
    "scheduler_version":"v1","policy_id":"policy","batch_id":"b","attempt_ids":[],"derived_rating":"Good",
    "applied_rating":"Good","rating_source":"derived","override":false,"item_count":1,"completed_at":"2026-01-01T00:00:00.000Z"
  }, {"applied_rating":"Manual"}],
  ["grammar_record_completed", {
    "lang":"fi","session_id":"s","record_id":"cr-fixture","curriculum_id":"c","exercised_facets":["part"],
    "exercise_instance_ids":[],"completed_at":"2026-01-01T00:00:00.000Z"
  }, {"record_id":"fixture"}],
  ["pathway_unlock", {
    "lang":"fi","pathway_id":"p","source":"frontier","content_version":"v1","frontier_index":1,
    "frontier_p":null,"threshold_p":0.5,"release_index":0
  }, {"frontier_index":-1}],
  ["pathway_reveal_seen", {"lang":"fi","pathway_id":"p"}, {"pathway_id":"1"}],
  ["lesson_reached", {"lang":"fi","payload":{"lesson_id":"lesson"}}, {"payload":{"lesson_id":""}}],
  ["checkpoint_reached", {
    "lang":"fi","lake_key":"fi|2026-01-01T00:00:00.000Z|0123456789abcdef|1","lake_index":1,"at":1,"n":1,
    "schedule_id":"0123456789abcdef","content_version":"v1","reset_epoch":"2026-01-01T00:00:00.000Z",
    "unlocks":[],"words":[],"words_total":0,"snapshot":{"learned_digest":"fixture"},
    "sentences_new":[],"grammar_new":[],"reader_new":[]
  }, {"lake_index":2}],
  ["checkpoint_seen", {"lang":"fi","lake_key":"fi|2026-01-01T00:00:00.000Z|0123456789abcdef|1"}, {"lang":"sv"}],
  ["checkpoint_words", {
    "lang":"fi","lake_key":"fi|2026-01-01T00:00:00.000Z|0123456789abcdef|1","reached_id":"ABCDEFGHJKMNPQRSTVWXYZABCD",
    "part":1,"words":["word"]
  }, {"words":[]}],
  ["checkpoint_sentences", {
    "lang":"fi","lake_key":"fi|2026-01-01T00:00:00.000Z|0123456789abcdef|1","reached_id":"ABCDEFGHJKMNPQRSTVWXYZABCD",
    "release":null,"ordinal_watermark":null,"count":0,"ids":[],"deferred":true
  }, {"count":1}],
  ["sentence_exposed", {
    "lang":"fi","session_id":"s","presentation_id":"p","sentence_id":"sent_p.","sentence_revision_id":"srev_fixture",
    "novelty_key":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "source_mode":"cloze","exposed_at":"2026-01-01T00:00:00.000Z"
  }, {"source_mode":"other"}],
  ["sentence_practice", {"lang":"fi","payload":{"result":"served","mode":"learn"}}, {"payload":{"result":"other"}}],
  ["grammar_point_met", {"lang":"fi","point_id":"point","met_at":"2026-01-01T00:00:00.000Z"}, {"point_id":"_"}],
  ["grammar_point_learned", {"lang":"fi","point_id":"point","via":"guided","learned_at":"2026-01-01T00:00:00.000Z"}, {"via":"other"}],
  ["guided_checked_card_completed", {
    "lang":"fi","evidence_key":"FI01.L1","evidence_version":1,"lesson_ordinal":1,"node_index":0,"card_id":"card"
  }, {"evidence_version":2}]
]"#;

#[test]
fn every_v1_learning_type_matches_service_examples() {
    let cases: Vec<(String, Value, Value)> = serde_json::from_str(LEARNING_CASES).unwrap();
    let mut seen = std::collections::HashSet::new();
    for (kind, mut event, changes) in cases {
        assert!(seen.insert(kind.clone()));
        event["id"] = reset()["id"].clone();
        event["type"] = json!(kind);
        event["device"] = json!("source_1");
        event["ts"] = json!(NOW);
        assert!(batch("source_1", std::slice::from_ref(&event)).is_ok(), "{kind}");
        event.as_object_mut().unwrap().extend(changes.as_object().unwrap().clone());
        let error = batch("source_1", &[event]).err().expect("bad event accepted");
        assert_eq!(error.code, "invalid-event", "{kind}");
        assert_eq!(error.extra, json!({"index":0}), "{kind}");
    }
    assert_eq!(seen.len(), 30);
}

// handler.ts:1073–1094 and 1097–1384. Each row selects a base payload,
// overlays the specified fields and records the service's acceptance.
const ATTEMPT_BASES: &str = r#"{
    "ordinary":{"context":"learn","mode":"typed","outcome":"correct"},
    "cloze":{"context":"cloze","mode":"cloze_typed","outcome":"incorrect","answer_match":"no_match",
        "sentence_id":"sent_p.","sentence_revision_id":"srev_fixture","occurrence_id":"occ_fixture",
        "cloze_content_version":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        "typed_submissions":2,"response_ms":100},
    "choice":{"context":"cloze","mode":"english_definition","outcome":"correct","answer_match":"exact",
        "sentence_id":"sent_p.","sentence_revision_id":"srev_fixture","occurrence_id":"occ_fixture",
        "cloze_content_version":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        "response_ms":0}
}"#;
const ATTEMPT_CASES: &str = r#"[
    ["ordinary",{"hidden_variant":"two words"},true],
    ["ordinary",{"hidden_variant":""},false],
    ["ordinary",{"hidden_variant":null},false],
    ["ordinary",{"hidden_variant":"a\u0085b"},false],
    ["ordinary",{"hidden_variant":"a\u2028b"},false],
    ["ordinary",{"hidden_variant":"a\u2029b"},false],
    ["ordinary",{"hidden_variant":"a\nb"},false],
    ["ordinary",{"hidden_variant":"A","outcome":"graded"},false],
    ["ordinary",{"hidden_variant":"A","mode":"flip_back"},false],
    ["ordinary",{"mode":"cloze_typed"},false],
    ["ordinary",{"typed_text":"A"},false],
    ["ordinary",{"soft_miss":{}},false],
    ["ordinary",{"rating":1.0,"typed_submissions":20,"response_ms":600000,"hint_used":false,
        "graduation_misses":100,"confirmed_failure":true,"selected_distractor":""},true],
    ["ordinary",{"rating":1.5},false],
    ["ordinary",{"typed_submissions":21},false],
    ["ordinary",{"response_ms":600001},false],
    ["ordinary",{"hint_used":0},false],
    ["ordinary",{"graduation_misses":101},false],
    ["ordinary",{"confirmed_failure":"true"},false],
    ["ordinary",{"selected_distractor":null},false],
    ["cloze",{"hidden_variant":"a","outcome":"correct","answer_match":"accepted_variant"},true],
    ["cloze",{"hidden_variant":"a","mode":"typed","outcome":"correct","answer_match":"accepted_variant","typed_submissions":1},true],
    ["cloze",{"hidden_variant":"a","outcome":"correct","answer_match":"optional_affix_variant"},false],
    ["cloze",{"hidden_variant":"a","outcome":"correct","answer_match":"exact"},false],
    ["cloze",{"hidden_variant":"a"},false],
    ["cloze",{"hidden_variant":"\t","outcome":"correct","answer_match":"accepted_variant"},false],
    ["cloze",{"soft_miss":{}},true],
    ["cloze",{"soft_miss":{"typed_text":"A\u030a-B’C'D","normalized_text":"å-b’c'd"}},true],
    ["cloze",{"mode":"typed","soft_miss":{"typed_text":"E\u0301","normalized_text":"é"}},true],
    ["cloze",{"soft_miss":{"typed_text":"A-\u0301","normalized_text":"a-\u0301"}},true],
    ["cloze",{"soft_miss":{"typed_text":"A","normalized_text":"A"}},false],
    ["cloze",{"soft_miss":{"typed_text":"A\u030a","normalized_text":"a\u030a"}},false],
    ["cloze",{"soft_miss":{"typed_text":"a b","normalized_text":"a b"}},false],
    ["cloze",{"soft_miss":{"typed_text":"a1","normalized_text":"a1"}},false],
    ["cloze",{"soft_miss":{"typed_text":"a--b","normalized_text":"a--b"}},false],
    ["cloze",{"soft_miss":{"typed_text":"a’","normalized_text":"a’"}},false],
    ["cloze",{"soft_miss":{"typed_text":"\u0301a","normalized_text":"\u0301a"}},false],
    ["cloze",{"soft_miss":{"typed_text":"a"}},false],
    ["cloze",{"soft_miss":{"normalized_text":"a"}},false],
    ["cloze",{"soft_miss":{"typed_text":"A","normalized_text":"a","extra":false}},false],
    ["cloze",{"soft_miss":null},false],
    ["cloze",{"soft_miss":[]},false],
    ["cloze",{"soft_miss":{},"typed_submissions":1},false],
    ["cloze",{"soft_miss":{},"outcome":"revealed"},false],
    ["cloze",{"soft_miss":{},"answer_match":"diagnostic_form"},false],
    ["cloze",{"soft_miss":{},"failure_class":"spelling","classification_source":"learner"},false],
    ["cloze",{"failure_class":"spelling","classification_source":"learner"},true],
    ["cloze",{"failure_class":"spelling","classification_source":"system"},false],
    ["cloze",{"failure_class":"spelling","classification_source":"system","answer_match":"orthographic_near_match"},true],
    ["cloze",{"failure_class":"form_production","classification_source":"system","answer_match":"diagnostic_form"},true],
    ["cloze",{"failure_class":"spelling"},false],
    ["cloze",{"classification_source":"learner"},false],
    ["cloze",{"hint_level":3,"hint_used":true,"surface":"ä"},true],
    ["cloze",{"hint_level":1},false],
    ["cloze",{"hint_level":4,"hint_used":true},false],
    ["cloze",{"surface":""},false],
    ["cloze",{"sentence_id":"wrong"},false],
    ["cloze",{"sentence_revision_id":"wrong"},false],
    ["cloze",{"occurrence_id":"wrong"},false],
    ["cloze",{"cloze_content_version":"wrong"},false],
    ["choice",{},true],
    ["choice",{"mode":"multiple_choice","outcome":"revealed","answer_match":"no_match"},true],
    ["choice",{"typed_submissions":1},false],
    ["choice",{"hidden_variant":"A","answer_match":"accepted_variant"},false],
    ["choice",{"soft_miss":{},"outcome":"incorrect","answer_match":"no_match"},false]
]"#;

#[test]
fn attempt_payloads_match_service_evidence_rules() {
    let bases: Value = serde_json::from_str(ATTEMPT_BASES).unwrap();
    let cases: Vec<(String, Value, bool)> = serde_json::from_str(ATTEMPT_CASES).unwrap();
    let mut event = reset();
    event["type"] = json!("attempt");
    event["concept"] = json!("item");
    for (i, (base, patch, accepted)) in cases.into_iter().enumerate() {
        let mut payload = bases[base.as_str()].clone();
        payload.as_object_mut().unwrap().extend(patch.as_object().unwrap().clone());
        event["payload"] = payload;
        assert_eq!(batch("source_1", std::slice::from_ref(&event)).is_ok(), accepted, "attempt {i}");
    }
    for (letters, accepted) in [(64, true), (65, false)] {
        let mut ordinary = bases["ordinary"].clone();
        ordinary["hidden_variant"] = json!("Ä".repeat(letters));
        assert_eq!(attempt(&ordinary, false), accepted);
        let mut cloze = bases["cloze"].clone();
        cloze["soft_miss"] = json!({"typed_text":"Ä".repeat(letters),"normalized_text":"ä".repeat(letters)});
        assert_eq!(attempt(&cloze, true), accepted);
    }
    assert!(!attempt(&bases["cloze"], false));
    assert!(!attempt_concept("\u{feff}"));
    assert!(attempt_concept("\u{85}"));
    assert!(attempt_concept(&"ä".repeat(128)));
    assert!(!attempt_concept(&"ä".repeat(129)));
}

#[test]
fn quiet_sign_out_after_16_minutes() {
    for seconds in [960, 900, 899] {
        let d = Fixture::new();
        let mut w = d.boot(FakeService::default());
        pair(&mut w);
        assert!(!w.service.offline);
        let now = w.access.as_ref().unwrap().sent + Duration::from_secs(seconds);
        let meta = d.path(META);
        hook(move |_, stage| {
            if stage == "cleanup" {
                assert!(serde_json::from_slice::<Meta>(&fs::read(&meta).unwrap()).is_ok_and(|m| m == Meta::erased()));
            }
            Ok(())
        });
        assert!(w.forget_with_clock(true, || now).is_ok());
        let reply = w.snapshot();
        assert_eq!(reply["phase"], "guest");
        assert!(w.access.is_none() && w.hint.is_none());
        assert!(w.keys.vault.load().is_ok_and(|m| m.mode == Mode::Erased));
        assert!(!d.path("slot-0.cred").exists());
        assert!(w.service.attempts.is_empty());
        assert_eq!(w.service.disconnects, (seconds < 900) as usize);
        if seconds < 900 {
            assert!(w.service.ended);
            assert!(reply["notice"].is_null());
        } else {
            assert_eq!(reply["notice"], "remote");
        }
    }
}

use base64::prelude::BASE64_STANDARD as STANDARD;
use std::{collections::{HashMap, VecDeque}, fs, io::{self, Read, Write}, path::PathBuf};
use store::{Bytes, OpKind::{self, Open, Seal}, Pipe, Pipes};

const GOOD: u128 = 0x2a1f877a4275431ab3f9ed1f5d8f6601;
const HOST: u128 = 0x5a1c6a86df9d4096b1d5a65e0862f19a;
const META: &str = "installed-v1.json";
const SLOT: &str = "slot-0.cred";
const NEXT: &str = "slot-1.cred";

// Faults are local to the test worker. A crash leaves the actual pinned
// directory as it was at the indicated syscall boundary.
type Hook = Box<dyn Fn(&str, &str) -> Result<()>>;
thread_local! { static HOOK: RefCell<Option<Hook>> = const { RefCell::new(None) }; }
pub(super) fn step(name: &str, stage: &str) -> Result<()> {
    HOOK.with_borrow(|h| h.as_ref().map_or(Ok(()), |f| f(name, stage)))
}
fn hook(f: impl Fn(&str, &str) -> Result<()> + 'static) { HOOK.set(Some(Box::new(f))) }

#[derive(Default, Clone, Copy, PartialEq)]
enum Fault {
    #[default] None,
    Absent, Refuse, WrongName, InvalidKey, ChangeKey, Oversize, BadBase64, Unpadded, Space, Truncate,
    SignOut, Cancel, LateSignOut, LateSuccess, Stall,
}
struct Chip {
    uid: Option<u32>, kind: u128, size: usize, fault: Fault,
    now: Instant, after_sample: Duration, delays: VecDeque<u64>, calls: Vec<(OpKind, usize)>,
    killed: usize, reaped: usize, sealed: HashMap<Vec<u8>, Bytes>,
    gate: Arc<Mutex<Gate>>,
}
#[derive(Clone)]
struct FakePipe(Arc<Mutex<Chip>>);
impl Default for FakePipe {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(Chip {
            uid: Some(1000), kind: GOOD, size: 32, fault: Fault::None,
            now: Instant::now(), after_sample: Duration::ZERO, delays: VecDeque::new(), calls: vec![],
            killed: 0, reaped: 0, sealed: HashMap::new(), gate: Arc::default(),
        })))
    }
}
impl FakePipe {
    fn state(&self) -> std::sync::MutexGuard<'_, Chip> { self.0.lock().unwrap() }
}

// Only random opaque handles go to the invented profile. The fake's map
// holds the invented cleartext in RAM. The reply waits for stdin EOF.
struct Input(mpsc::Sender<Bytes>);
impl Write for Input {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.0.send(Zeroizing::new(data.to_vec())).map_err(|_| io::ErrorKind::BrokenPipe)?;
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> { Ok(()) }
}
struct Output {
    rx: Option<mpsc::Receiver<Bytes>>, pipe: FakePipe, op: OpKind, slot: usize,
    bytes: Bytes, offset: usize,
}
impl Read for Output {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if let Some(rx) = self.rx.take() {
            let input = rx.recv().map_err(|_| io::ErrorKind::BrokenPipe)?;
            assert!(rx.recv().is_err());
            let mut c = self.pipe.state();
            let fault = c.fault;
            if self.op == Seal {
                let prefix = format!("omalang-installed-v1-{}\0", self.slot);
                assert!(input.starts_with(prefix.as_bytes()) && input.len() <= 1024);
                assert!(store::pair(&input[prefix.len()..]).is_ok());
                let mut blob = c.kind.to_be_bytes().to_vec();
                blob.extend_from_slice(generation().as_bytes());
                blob.resize(c.size, 0);
                let mut encoded = STANDARD.encode(&blob);
                c.sealed.insert(blob, input);
                match fault {
                    Fault::BadBase64 => encoded.push('!'),
                    Fault::Unpadded => encoded = encoded.trim_end_matches('=').to_string(),
                    Fault::Space => encoded.insert(2, ' '),
                    Fault::Oversize => encoded.push_str(&"\n".repeat(16385)),
                    _ if encoded.len() >= 4 => encoded.insert_str(4, "\r\n"),
                    _ => (),
                }
                self.bytes = Zeroizing::new(encoded.into_bytes());
            } else {
                let blob = STANDARD.decode(&input).map_err(|_| io::ErrorKind::InvalidData)?;
                assert!(STANDARD.encode(&blob).as_bytes() == input.as_slice());
                self.bytes = c.sealed.get(&blob).cloned().ok_or(io::ErrorKind::InvalidData)?;
                match fault {
                    Fault::WrongName => self.bytes[0] ^= 1,
                    Fault::InvalidKey => self.bytes.truncate(24),
                    Fault::ChangeKey => *self.bytes.last_mut().unwrap() ^= 1,
                    Fault::Oversize => self.bytes.resize(1025, 0),
                    Fault::Truncate => self.bytes.truncate(7),
                    _ => (),
                }
            }
        }
        let count = (self.bytes.len()-self.offset).min(buf.len()).min(127);
        buf[..count].copy_from_slice(&self.bytes[self.offset..self.offset+count]);
        self.offset += count;
        Ok(count)
    }
}
impl Pipe for FakePipe {
    fn uid(&self) -> io::Result<u32> { self.state().uid.ok_or(io::ErrorKind::NotFound.into()) }
    fn now(&self) -> Instant {
        let mut c = self.state();
        let now = c.now;
        // A one-shot delay after the clock sample models work outside the pipes.
        let elapsed = std::mem::take(&mut c.after_sample);
        c.now += elapsed;
        now
    }
    fn run_creds(&self, op: OpKind, slot: usize) -> Result<Pipes> {
        let mut c = self.state();
        c.calls.push((op, slot));
        if c.fault == Fault::Absent { return Err(fail("locked")) }
        let mut delay = c.delays.pop_front().unwrap_or_default();
        let (tx, rx) = mpsc::channel();
        let pipe = self.clone();
        let mut done = false;
        Ok(Pipes {
            stdin: Box::new(Input(tx)),
            stdout: Box::new(Output { rx: Some(rx), pipe: self.clone(), op, slot, bytes: Zeroizing::new(vec![]), offset: 0 }),
            wait: Box::new(move |stop| {
                let mut c = pipe.state();
                if done { return Ok(Some(false)) }
                if stop { c.killed += 1; }
                else if delay > 0 {
                    let tick = delay.min(100);
                    c.now += Duration::from_millis(tick);
                    delay -= tick;
                    return Ok(None)
                } else if c.fault == Fault::Stall {
                    c.now += Duration::from_millis(500);
                    return Ok(None)
                } else if matches!(c.fault, Fault::SignOut | Fault::Cancel | Fault::LateSignOut) {
                    let mut g = c.gate.lock().unwrap();
                    let generation = g.generation.clone();
                    let req = if c.fault == Fault::Cancel { Request::Cancel { generation } }
                        else { Request::SignOut { generation } };
                    assert!(g.admit(&req).is_ok());
                    if c.fault != Fault::LateSignOut { return Ok(None) }
                } else if c.fault == Fault::LateSuccess {
                    c.now += Duration::from_secs(3);
                }
                done = true;
                c.reaped += 1;
                Ok(Some(!stop && c.fault != Fault::Refuse))
            }),
        })
    }
}

type ChipWorker = Worker<store::Store<FakePipe>, FakeService>;
struct Fixture { root: PathBuf, pipe: FakePipe }
impl Fixture {
    fn new() -> Self {
        Self { root: std::env::temp_dir().join(generation()), pipe: FakePipe::default() }
    }
    fn path(&self, file: &str) -> PathBuf { self.root.join("installed").join(file) }
    fn boot(&self, service: FakeService) -> ChipWorker {
        let gate = Arc::new(Mutex::new(Gate::default()));
        self.pipe.state().gate = Arc::clone(&gate);
        let profile = Arc::new(profile_lock::Profile::open(&self.root).unwrap());
        let fence = gate.clone();
        let vault = store::Store::with_pipe(profile, move || fence.lock().unwrap().barred, self.pipe.clone());
        Worker::new(vault, service, gate)
    }
    fn restart(&self, w: ChipWorker) -> ChipWorker {
        drop(w.keys);
        self.boot(w.service)
    }
    fn owner(&self) -> ChipWorker {
        let mut w = self.boot(FakeService::default());
        pair(&mut w);
        assert!(w.keys.memory.is_none());
        w
    }
    fn files(&self) -> HashMap<String, Vec<u8>> {
        fs::read_dir(self.path("")).unwrap().map(|e| {
            let e = e.unwrap();
            (e.file_name().into_string().unwrap(), fs::read(e.path()).unwrap())
        }).collect()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        HOOK.set(None);
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn v262_kinds_before_any_write_or_decrypt() {
    // creds-util.h 86–109 in declaration order, then null and unknown IDs.
    for kind in [
        HOST, 0x55b9ed1d38594d43a8319d2ebb332ac6, 0x0c7cc07b117645919c4b0bea08bc20fe,
        0x93a894094874449090caf2fc93cab553, 0xef4ac13679a9480ea7db68897f9f165d,
        0xfaf7eb9341e3412ca1a436f95a29362f, 0xaf4950a849134eb1a73846304ff30c05,
        0xadbc4ca3efb64201ba881b6f2e4095ea, 0xd4062dfb71ad4c86804b40ef1180f1fc,
        0x5e2d5c7603724eaf843c6fb5f64098f5, 0x1414258818a240cd900bce862db5c7b9,
        GOOD, 0xafbfeaaceb6a4a3795419d135c47f37b, 0x16e492949f94400286758f94b7c52bc7,
        0xa219cb0785b24c04b16d18cab9d2ee01, 0, u128::MAX, GOOD ^ 1,
    ] {
        let d = Fixture::new();
        d.pipe.state().kind = kind;
        let mut w = d.boot(FakeService::default());
        let allowed = matches!(kind, GOOD | 0x16e492949f94400286758f94b7c52bc7);
        if !allowed { hook(|_, _| panic!("unexpected candidate write")); }
        pair(&mut w);
        assert_eq!(w.keys.memory.is_none(), allowed);
        if allowed {
            assert_eq!(d.pipe.state().calls, [(Seal, 0), (Open, 0), (Open, 0)]);
            assert_eq!(d.restart(w).phase, "offline");
        } else {
            assert_eq!(d.pipe.state().calls, [(Seal, 0)]);
            assert_eq!(d.files().len(), 1);
            assert_eq!(w.snapshot()["notice"], "memory");
            assert_eq!(d.restart(w).phase, "guest");
        }
    }
}

#[test]
fn planted_host_only_never_reaches_decrypt() {
    let d = Fixture::new();
    let w = d.owner();
    let mut blob = fs::read(d.path(SLOT)).unwrap();
    let mut c = d.pipe.state();
    let input = c.sealed.remove(&blob).unwrap();
    blob[..16].copy_from_slice(&HOST.to_be_bytes());
    c.sealed.insert(blob.clone(), input); // Fake would successfully open it.
    c.calls.clear();
    drop(c);
    fs::write(d.path(SLOT), blob).unwrap();
    let before = d.files();
    let w = d.restart(w);
    assert_eq!(w.phase, "locked");
    assert!(d.pipe.state().calls.is_empty() && d.files() == before);
}

#[test]
fn fresh_refusals_and_binary_limits_are_memory_only() {
    use Fault::*;
    for fault in [Absent, Refuse, WrongName, ChangeKey, InvalidKey, Truncate, Oversize, BadBase64, Unpadded, Space, Stall] {
        let d = Fixture::new();
        d.pipe.state().fault = fault;
        let mut w = d.boot(FakeService::default());
        hook(|_, _| panic!("wrote before verification"));
        pair(&mut w);
        assert_eq!(w.snapshot()["store"], "memory");
        assert_eq!(w.snapshot()["notice"], "memory");
        w.access = Option::None;
        assert_eq!(pull(&mut w)["ok"], true);
        assert_eq!(d.files().len(), 1);
        assert_eq!(d.restart(w).phase, "guest");
        if matches!(fault, Stall | Oversize) {
            assert_eq!(d.pipe.state().killed, 1);
            assert_eq!(d.pipe.state().reaped, 1);
        }
    }
    for size in [0, 16, 17, 8192, 8193] {
        let d = Fixture::new();
        d.pipe.state().size = size;
        let mut w = d.boot(FakeService::default());
        pair(&mut w);
        assert_eq!(w.keys.memory.is_none(), matches!(size, 17 | 8192));
        if w.keys.memory.is_some() { assert_eq!(d.pipe.state().calls, [(Seal, 0)]); }
    }
    for uid in [Some(0), Option::None] {
        let d = Fixture::new();
        d.pipe.state().uid = uid;
        let mut w = d.boot(FakeService::default());
        pair(&mut w);
        assert!(w.keys.memory.is_some() && d.pipe.state().calls.is_empty());
    }
}

#[test]
fn locked_refusals_preserve_owner_files_and_hide_identity() {
    for fault in [Fault::Absent, Fault::Refuse, Fault::WrongName, Fault::Truncate, Fault::Oversize, Fault::Stall, Fault::LateSuccess] {
        let d = Fixture::new();
        let w = d.owner();
        let before = d.files();
        d.pipe.state().fault = fault;
        let mut w = d.restart(w);
        let first = action(&mut w, "status");
        assert_eq!(first["value"]["phase"], "locked");
        assert_eq!(first["value"]["notice"], "locked");
        assert!(first["value"]["account"].is_null() && first["value"]["device"].is_null());
        assert!(w.hint.is_none() && w.access.is_none() && d.files() == before);
        d.pipe.state().fault = Fault::None;
        assert_eq!(action(&mut w, "status")["value"]["account"], ACCOUNT);
    }
    for fault in [Fault::InvalidKey, Fault::None] {
        let d = Fixture::new();
        let w = d.owner();
        if fault == Fault::None { fs::remove_file(d.path(SLOT)).unwrap() }
        d.pipe.state().fault = fault;
        let meta = d.path(META);
        hook(move |_, stage| {
            if stage == "cleanup" {
                assert!(serde_json::from_slice::<Meta>(&fs::read(&meta).unwrap()).is_ok_and(|m| m.mode == Mode::Disconnected));
            }
            Ok(())
        });
        let w = d.restart(w);
        assert_eq!(w.phase, "disconnected");
        assert_eq!(w.snapshot()["account"], ACCOUNT);
        assert_eq!(w.notice, Some("proof-failed"));
        assert!(!d.path(SLOT).exists());
        d.pipe.state().calls.clear();
        assert_eq!(d.restart(w).phase, "disconnected");
        assert!(d.pipe.state().calls.is_empty());
    }
}

fn rotating(d: &Fixture) -> ChipWorker {
    let mut w = d.owner();
    w.access = None;
    w.service.paused = true;
    assert_eq!(pull(&mut w)["error"], "paused");
    w.service.paused = false;
    assert!(w.meta.mode == Mode::Rotating);
    d.pipe.state().calls.clear();
    w
}

#[test]
fn rotating_boot_shares_three_seconds_and_retries_once() {
    let d = Fixture::new();
    let w = rotating(&d);
    let before = d.files();
    let start = d.pipe.now();
    d.pipe.state().delays = [2500, 1000].into();
    let mut w = d.restart(w);
    assert_eq!(d.pipe.now()-start, Duration::from_secs(3));
    assert_eq!(d.pipe.state().killed, 1);
    assert_eq!(action(&mut w, "status")["value"]["phase"], "locked");
    assert_eq!(d.pipe.state().calls, [(Open, 0), (Open, 1)]);
    assert!(w.access.is_none() && d.files() == before);
    d.pipe.state().delays = [1500, 1400].into();
    let reply = action(&mut w, "status");
    assert_eq!(reply["value"]["phase"], "offline");
    assert_eq!(reply["value"]["account"], ACCOUNT);
    assert_eq!(d.pipe.now()-start, Duration::from_millis(5900));
    assert_eq!(action(&mut w, "status")["value"]["phase"], "offline");
    assert_eq!(d.pipe.state().calls, [(Open, 0), (Open, 1), (Open, 0), (Open, 1)]);
    assert!(d.files() == before);
}

#[test]
fn try_again_opens_two_slow_slots_after_locked_start() {
    let d = Fixture::new();
    let w = rotating(&d);
    let before = d.files();
    let start = d.pipe.now();
    d.pipe.state().delays = [1600, 1600, 1600, 1600].into();
    let mut w = d.restart(w);
    assert_eq!(action(&mut w, "status")["value"]["phase"], "locked");
    assert_eq!(d.pipe.now()-start, Duration::from_secs(3));
    assert_eq!(d.pipe.state().calls, [(Open, 0), (Open, 1)]);
    let retry = action(&mut w, "status");
    assert_eq!(retry["value"]["phase"], "offline");
    assert_eq!(retry["value"]["account"], ACCOUNT);
    assert_eq!(d.pipe.now()-start, Duration::from_millis(6200));
    assert_eq!(d.pipe.state().calls, [(Open, 0), (Open, 1), (Open, 0), (Open, 1)]);
    assert!(d.files() == before);
}

fn locked_rotation(d: &Fixture) -> ChipWorker {
    let w = rotating(d);
    d.pipe.state().fault = Fault::Refuse;
    let mut w = d.restart(w);
    assert_eq!(action(&mut w, "status")["value"]["phase"], "locked");
    d.pipe.state().fault = Fault::None;
    d.pipe.state().calls.clear();
    w
}

#[test]
fn try_again_kills_a_stalled_child_at_five_seconds() {
    let d = Fixture::new();
    let mut w = locked_rotation(&d);
    let before = d.files();
    let start = d.pipe.now();
    let reaped = d.pipe.state().reaped;
    d.pipe.state().fault = Fault::Stall;
    assert_eq!(action(&mut w, "status")["value"]["phase"], "locked");
    assert_eq!(d.pipe.now()-start, Duration::from_secs(5));
    assert_eq!(d.pipe.state().calls, [(Open, 0)]);
    assert_eq!(d.pipe.state().killed, 1);
    assert_eq!(d.pipe.state().reaped, reaped+1);
    assert!(w.access.is_none() && d.files() == before);
}

#[test]
fn try_again_shares_ten_seconds_including_work_between_clock_samples() {
    let d = Fixture::new();
    let mut w = locked_rotation(&d);
    let before = d.files();
    let start = d.pipe.now();
    // One second of setup leaves nine for both slots. Each would finish
    // inside its own five seconds, but the second hits the shared limit.
    d.pipe.state().after_sample = Duration::from_secs(1);
    d.pipe.state().delays = [4500, 4500].into();
    let reply = action(&mut w, "status");
    assert_eq!(reply["value"]["phase"], "locked");
    assert!(reply["value"]["account"].is_null() && w.access.is_none());
    assert_eq!(d.pipe.now()-start, Duration::from_secs(10));
    assert_eq!(d.pipe.state().calls, [(Open, 0), (Open, 1)]);
    assert_eq!(d.pipe.state().killed, 1);
    assert!(d.files() == before);
    // Only the next press starts another attempt, with a fresh budget.
    d.pipe.state().delays = [4900, 4900].into();
    assert_eq!(action(&mut w, "status")["value"]["account"], ACCOUNT);
    assert_eq!(d.pipe.now()-start, Duration::from_millis(19800));
    assert!(d.files() == before);
}

#[test]
fn counts_and_five_seconds_per_child() {
    let d = Fixture::new();
    let mut w = d.boot(FakeService::default());
    assert_eq!(action(&mut w, "status")["value"]["phase"], "guest");
    assert!(d.pipe.state().calls.is_empty());
    d.pipe.state().delays = [4900, 4900, 4900].into();
    action(&mut w, "start");
    probe(&mut w, false);
    assert_eq!(d.pipe.state().calls, [(Seal, 0), (Open, 0)]);
    assert_eq!(probe(&mut w, true)["value"]["store"], "system");
    assert_eq!(d.pipe.state().calls, [(Seal, 0), (Open, 0), (Open, 0)]);
    d.pipe.state().calls.clear();
    w.access.as_mut().unwrap().sent -= Duration::from_secs(869);
    assert_eq!(pull(&mut w)["ok"], true);
    assert!(d.pipe.state().calls.is_empty());
    w.access.as_mut().unwrap().sent -= Duration::from_secs(1);
    d.pipe.state().delays = [4900, 4900, 4900].into();
    assert_eq!(pull(&mut w)["ok"], true);
    assert_eq!(d.pipe.state().calls, [(Open, 0), (Seal, 1), (Open, 1)]);
    d.pipe.state().calls.clear();
    d.pipe.state().delays = [700].into();
    let mut w = d.restart(w);
    assert_eq!(action(&mut w, "status")["value"]["account"], ACCOUNT);
    assert_eq!(d.pipe.state().calls, [(Open, 1)]);
    let t = d.pipe.now();
    d.pipe.state().delays = [5000].into();
    assert_eq!(pull(&mut w)["error"], "locked");
    assert_eq!(d.pipe.now()-t, Duration::from_secs(5));
    assert_eq!(d.pipe.state().killed, 1);
}

#[test]
fn stalled_or_late_result_after_sign_out_never_writes() {
    for fault in [Fault::SignOut, Fault::LateSignOut, Fault::Cancel] {
        let d = Fixture::new();
        let mut w = d.boot(FakeService::default());
        let cancel = fault == Fault::Cancel;
        if cancel { action(&mut w, "start"); probe(&mut w, false); }
        let generation = w.generation.clone();
        let start = d.pipe.now();
        let before = d.files();
        let reaped = d.pipe.state().reaped;
        d.pipe.state().fault = fault;
        hook(|_, _| panic!("late write"));
        let reply = if cancel { probe(&mut w, true) } else { action(&mut w, "start") };
        assert_eq!(reply["error"], "changed");
        assert_eq!(d.pipe.now(), start);
        assert_eq!(d.pipe.state().killed, usize::from(fault != Fault::LateSignOut));
        assert_eq!(d.pipe.state().reaped, reaped+1);
        assert!(w.keys.memory.is_none() && w.access.is_none() && d.files() == before);
        HOOK.set(None);
        let req = if cancel { Request::Cancel { generation } } else { Request::SignOut { generation } };
        assert_eq!(w.run(&req)["value"]["phase"], "guest");
        assert!(w.keys.vault.load().is_ok_and(|m| m.mode == Mode::Erased));
        assert_eq!(d.restart(w).phase, "guest");
    }
}

#[test]
fn changed_readback_blocks_commit() {
    let d = Fixture::new();
    let mut w = d.owner();
    let original = d.files();
    let next = d.path(NEXT);
    hook(move |name, stage| {
        if name == NEXT && stage == "directory-sync" {
            let mut blob = fs::read(&next).unwrap();
            *blob.last_mut().unwrap() ^= 1;
            fs::write(&next, blob).unwrap();
        }
        Ok(())
    });
    w.access = None;
    assert_eq!(pull(&mut w)["error"], "storage");
    assert!(w.service.attempts.is_empty() && w.access.is_none());
    assert!(fs::read(d.path(META)).unwrap() == original[META]);
    assert!(fs::read(d.path(SLOT)).unwrap() == original[SLOT]);
    assert_eq!(d.pipe.state().calls[3..], [(Open, 0), (Seal, 1), (Open, 1)]);
    HOOK.set(None);
    assert_eq!(d.restart(w).phase, "offline");
    assert!(d.files() == original);
}

#[test]
fn private_slots_and_temps_never_follow_or_replace_suspicious_entries() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    for kind in ["symlink", "links", "rights", "directory"] {
        let d = Fixture::new();
        let mut w = d.owner();
        let path = d.path(NEXT);
        let target = d.path("other");
        fs::write(&target, b"untouched").unwrap();
        match kind {
            "symlink" => symlink(&target, &path).unwrap(),
            "links" => fs::hard_link(&target, &path).unwrap(),
            "rights" => {
                fs::write(&path, b"untouched").unwrap();
                fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            }
            _ => fs::create_dir(&path).unwrap(),
        }
        w.access = None;
        assert!(pull(&mut w)["ok"] == false);
        assert!(w.service.attempts.is_empty());
        assert_eq!(action(&mut w, "signOut")["value"]["phase"], "guest");
        assert!(path.exists() && fs::read(&target).unwrap() == b"untouched");
        if kind != "directory" { assert!(fs::read(&path).unwrap() == b"untouched"); }
        fs::rename(&path, d.path(SLOT)).unwrap();
        let mut w = d.restart(w);
        pair(&mut w);
        assert!(w.keys.memory.is_some() && d.path(SLOT).exists());
    }
    let d = Fixture::new();
    let w = d.owner();
    let tmp = format!(".slot-1-{}.tmp", generation());
    symlink(d.path(SLOT), d.path(&tmp)).unwrap();
    fs::write(d.path(".slot-0-stray.tmp"), b"keep").unwrap();
    fs::set_permissions(d.path(SLOT), fs::Permissions::from_mode(0o640)).unwrap();
    d.pipe.state().calls.clear();
    assert_eq!(d.restart(w).phase, "locked");
    assert!(d.path(&tmp).is_symlink() && d.path(".slot-0-stray.tmp").exists());
    assert!(d.pipe.state().calls.is_empty());
}

#[test]
fn rotating_rejects_swapped_truncated_changed_and_missing_slots() {
    for case in ["swap", "short", "changed", "too-big", "missing-old", "missing-next"] {
        let d = Fixture::new();
        let w = rotating(&d);
        let mut blob = fs::read(d.path(NEXT)).unwrap();
        match case {
            "swap" => fs::write(d.path(NEXT), fs::read(d.path(SLOT)).unwrap()).unwrap(),
            "short" => fs::write(d.path(NEXT), &blob[..16]).unwrap(),
            "changed" => {
                *blob.last_mut().unwrap() ^= 1;
                fs::write(d.path(NEXT), blob).unwrap();
            }
            "too-big" => fs::write(d.path(NEXT), vec![0; 8193]).unwrap(),
            "missing-old" => fs::remove_file(d.path(SLOT)).unwrap(),
            _ => fs::remove_file(d.path(NEXT)).unwrap(),
        }
        let before = d.files();
        let w = d.restart(w);
        if case.starts_with("missing") {
            assert_eq!(w.phase, "disconnected");
            assert_eq!(w.snapshot()["account"], ACCOUNT);
            assert!(!d.path(SLOT).exists() && !d.path(NEXT).exists());
        } else {
            assert_eq!(w.phase, "locked");
            assert!(d.files() == before && w.snapshot()["account"].is_null());
        }
    }
}

#[test]
fn crash_at_slot_metadata_and_cleanup_boundaries() {
    use std::cell::Cell;
    use std::rc::Rc;
    for (name, occurrence) in [(NEXT, 1), (META, 1), (META, 2), (SLOT, 1)] {
        let stages: &[&str] = if name == SLOT { &["cleanup", "unlink", "cleanup-sync"] }
            else { &["create", "write", "sync", "rename", "directory-sync", "readback"] };
        for &stage in stages {
            let d = Fixture::new();
            let mut w = d.owner();
            w.access = None;
            let hits = Rc::new(Cell::new(0));
            let hit = hits.clone();
            hook(move |n, s| {
                if n == name && s == stage {
                    hit.set(hit.get()+1);
                    if hit.get() == occurrence { return Err(fail("storage")) }
                }
                Ok(())
            });
            let result = action(&mut w, "resume");
            HOOK.set(None);
            assert_eq!(hits.get(), occurrence);
            if name != SLOT {
                assert_eq!(result["error"], "storage");
                assert!(w.access.is_none());
            }
            assert_eq!(w.service.data, 0);
            let durable = w.keys.vault.load().ok().unwrap();
            if durable.mode == Mode::Rotating {
                assert!(d.path(SLOT).exists() && d.path(NEXT).exists());
            }
            if name == NEXT || occurrence == 1 && name == META { assert!(w.service.attempts.is_empty()); }
            let mut w = d.restart(w);
            assert_eq!(w.phase, "offline");
            assert!(d.files().keys().all(|n| !n.starts_with('.')));
            assert!(w.access.is_none() && w.hint.is_none());
            if durable.mode == Mode::Ready { assert!(!d.path([NEXT, SLOT][durable.slot]).exists()); }
            assert_eq!(pull(&mut w)["ok"], true);
            if w.service.attempts.len() == 2 {
                if durable.mode == Mode::Rotating {
                    assert!(w.service.attempts[0] == w.service.attempts[1]);
                    assert_eq!(w.service.rotations, 1);
                } else { assert!(w.service.attempts[0].1 == w.service.attempts[1].0); }
            }
        }
    }
}

#[test]
fn lost_replies_restart_same_transition_then_spent_proof_disconnects() {
    for drops in [1, 2, 3] {
        let d = Fixture::new();
        let mut w = d.owner();
        w.access = None;
        w.service.drops = drops;
        // Force restart before using the renewed lease, even for one or two
        // lost replies. The service has already committed the transition.
        let meta = d.path(META);
        hook(move |name, stage| {
            if name == META && stage == "write" &&
                serde_json::from_slice::<Meta>(&fs::read(&meta).unwrap()).is_ok_and(|m| m.mode == Mode::Rotating)
            { return Err(fail("storage")) }
            Ok(())
        });
        assert_eq!(pull(&mut w)["error"], if drops == 3 { "retry" } else { "storage" });
        HOOK.set(None);
        assert!(w.access.is_none() && w.service.data == 0 && w.meta.mode == Mode::Rotating);
        let spent = d.files();
        let mut w = d.restart(w);
        assert_eq!(pull(&mut w)["ok"], true);
        assert!(w.service.attempts.iter().all(|pair| pair == &w.service.attempts[0]));
        assert_eq!(w.service.rotations, 1);
        assert_eq!(w.service.data, 1);
        assert!(w.service.previous.is_none());
        for name in [META, SLOT, NEXT] {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new().create(true).write(true).truncate(true).mode(0o600)
                .open(d.path(name)).unwrap().write_all(&spent[name]).unwrap();
        }
        let mut w = d.restart(w);
        assert_eq!(pull(&mut w)["error"], "proof-failed");
        assert!(w.service.ended && w.access.is_none() && w.phase == "disconnected");
    }
}

#[test]
fn sign_out_stops_renewal_before_denial_and_cleanup() {
    let d = Fixture::new();
    let mut w = d.owner();
    let req = Request::SignOut { generation: w.generation.clone() };
    w.access = None;
    d.pipe.state().fault = Fault::SignOut;
    let before = d.files();
    let now = d.pipe.now();
    assert_eq!(pull(&mut w)["error"], "changed");
    assert!(w.service.attempts.is_empty() && d.files() == before);
    assert_eq!(d.pipe.now(), now);
    assert_eq!(d.pipe.state().killed, 1);
    assert_eq!(d.pipe.state().reaped, 4);
    let meta = d.path(META);
    hook(move |_, stage| {
        if stage == "cleanup" {
            assert!(serde_json::from_slice::<Meta>(&fs::read(&meta).unwrap()).is_ok_and(|m| m == Meta::erased()));
        }
        Ok(())
    });
    assert_eq!(w.run(&req)["value"]["phase"], "guest");
    assert!(!d.path(SLOT).exists() && w.access.is_none());
    assert_eq!(d.restart(w).phase, "guest");
}

#[test]
fn late_unseal_after_sign_out_is_changed() {
    let d = Fixture::new();
    let mut w = d.owner();
    let before = d.files();
    let req = Request::SignOut { generation: w.generation.clone() };
    d.pipe.state().fault = Fault::LateSignOut;
    assert!(matches!(w.keys.get(0), Err(e) if e.code == "changed"));
    assert!(d.files() == before);
    assert_eq!(w.run(&req)["value"]["phase"], "guest");
    assert!(w.access.is_none() && w.hint.is_none());
    assert_eq!(d.restart(w).phase, "guest");
}

#[test]
fn expired_deadline_or_invalid_uid_never_spawns() {
    let d = Fixture::new();
    let w = d.owner();
    d.pipe.state().calls.clear();
    assert!(matches!(w.keys.get_by(0, Some(d.pipe.now())), Err(e) if e.code == "locked"));
    let before = d.files();
    d.pipe.state().uid = None;
    let mut w = d.restart(w);
    assert_eq!(action(&mut w, "status")["value"]["phase"], "locked");
    d.pipe.state().uid = Some(0);
    assert_eq!(action(&mut w, "status")["value"]["phase"], "locked");
    assert!(d.pipe.state().calls.is_empty() && d.files() == before);
}

#[test]
fn interrupted_system_pairing_is_guest_and_never_retries_a_claim() {
    for claim in [false, true] {
        let d = Fixture::new();
        let mut w = d.boot(FakeService::default());
        action(&mut w, "start");
        assert!(d.path(SLOT).exists() && w.keys.vault.load().is_ok_and(|m| m == Meta::erased()));
        if claim {
            probe(&mut w, false);
            w.service.lost_claim = true;
            assert_eq!(probe(&mut w, true)["error"], "retry");
            assert_eq!(w.service.access, 1);
            assert!(w.access.is_none());
            assert_eq!(probe(&mut w, true)["error"], "forbidden");
        }
        d.pipe.state().calls.clear();
        let w = d.restart(w);
        assert!(d.pipe.state().calls.is_empty() && !d.path(SLOT).exists());
        assert_eq!(w.phase, "guest");
    }
}

#[test]
fn ambiguous_legacy_marker_blocks_replacement_in_invented_profile() {
    let d = Fixture::new();
    let w = d.owner();
    fs::remove_file(d.path(SLOT)).unwrap();
    fs::write(d.path("approved-collection"), b"invented marker").unwrap();
    let before = d.files();
    d.pipe.state().calls.clear();
    let mut w = d.restart(w);
    assert_eq!(action(&mut w, "status")["value"]["phase"], "locked");
    assert_eq!(action(&mut w, "signOut")["error"], "storage");
    assert_eq!(action(&mut w, "status")["value"]["notice"], "storage");
    assert!(d.pipe.state().calls.is_empty() && d.files() == before);
}

#[test]
fn retry_after_rename_requires_durable_rotation_before_send() {
    let d = Fixture::new();
    let mut w = d.owner();
    w.access = None;
    hook(|name, stage| {
        if name == META && stage == "rename" { return Err(fail("storage")) }
        Ok(())
    });
    assert_eq!(pull(&mut w)["error"], "storage");
    let next = fs::read(d.path(NEXT)).unwrap();
    assert_eq!(pull(&mut w)["error"], "storage");
    assert!(w.service.attempts.is_empty() && w.access.is_none());
    assert!(fs::read(d.path(NEXT)).unwrap() == next);
    HOOK.set(None);
    assert_eq!(pull(&mut w)["ok"], true);
    assert_eq!(w.service.rotations, 1);
    assert!(fs::read(d.path(NEXT)).unwrap() == next);
}

#[test]
fn missing_slot_failed_denial_stays_locked_until_durable() {
    let d = Fixture::new();
    let w = rotating(&d);
    fs::remove_file(d.path(NEXT)).unwrap();
    hook(|name, stage| {
        if name == META && stage == "write" { return Err(fail("storage")) }
        Ok(())
    });
    let mut w = d.restart(w);
    let status = action(&mut w, "status");
    assert_eq!(status["value"]["phase"], "locked");
    assert_eq!(status["value"]["notice"], "storage");
    assert!(status["value"]["account"].is_null() && d.path(SLOT).exists());
    HOOK.set(None);
    assert_eq!(action(&mut w, "status")["value"]["phase"], "disconnected");
    assert!(!d.path(SLOT).exists() && w.snapshot()["account"] == ACCOUNT);
}
