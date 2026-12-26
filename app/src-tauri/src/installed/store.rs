use super::*;
use base64::{Engine as _, prelude::BASE64_STANDARD as STANDARD};
use ring::signature::{ EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING };
use std::{fs, io::{self, ErrorKind, Read, Write}, os::unix::fs::MetadataExt, thread};

#[derive(Serialize, Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode { Erased, Ready, Rotating, Disconnected }

#[derive(Serialize, Deserialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Meta {
    pub v: u8, pub mode: Mode, pub account: Option<String>, pub device: Option<String>,
    pub last: Option<String>, pub slot: usize,
}

impl Meta {
    pub fn erased() -> Self {
        Self { v: 1, mode: Mode::Erased, account: None, device: None, last: None, slot: 0 }
    }

    fn valid(&self) -> bool {
        if self.mode == Mode::Erased { return *self == Self::erased() }
        self.v == 1 && self.slot <= 1 && (self.mode != Mode::Disconnected || self.slot == 0)
             && self.account.as_deref().is_some_and(uuid)
             && self.device.as_deref().is_some_and(uuid)
             && self.last.as_deref().and_then(millis).is_some()
    }
}

pub(super) type Bytes = Zeroizing<Vec<u8>>;
pub(super) trait Vault {
    fn now(&self) -> Instant { Instant::now() }
    fn clean_temps(&self) {}
    fn held(&self) -> bool;
    fn load(&self) -> Result<Meta>;
    fn commit(&mut self, meta: &Meta) -> Result<()>;
    fn read(&self, slot: usize, deadline: Option<Instant>) -> Result<Bytes>;
    fn write(&mut self, slot: usize, key: &[u8]) -> Result<()>;
    fn remove(&mut self, slot: usize);
}

pub(super) fn pair(raw: &[u8]) -> Result<EcdsaKeyPair> {
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, raw, &SystemRandom::new())
        .map_err(|_|fail("proof-failed"))
}

pub(super) fn public(key: &EcdsaKeyPair) -> String { B64.encode(key.public_key().as_ref()) }

pub(super) struct Keys<V> {
    pub vault: V,
    pub memory: Option<[Option<Bytes>; 2]>,
}
impl<V: Vault> Keys<V> {
    pub fn get(&self, slot: usize) -> Result<EcdsaKeyPair> {
        self.get_by(slot, None)
    }

    pub fn get_by(&self, slot: usize, deadline: Option<Instant>) -> Result<EcdsaKeyPair> {
        let raw = match &self.memory {
            Some(m) => m[slot].clone().ok_or_else(|| fail("proof-failed"))?,
            None => self.vault.read(slot, deadline)?,
        };
        checked_pair(&raw)
    }

    pub fn create(&mut self, slot: usize) -> Result<String> {
        let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new())
            .map_err(|_|fail("storage"))?;
        let raw = Zeroizing::new(doc.as_ref().to_vec());
        let expected = public(&pair(&raw)?);
        if let Some(m) = &mut self.memory {
            m[slot] = Some(raw);
            if public(&self.get(slot)?) != expected { return Err(fail("storage")) }
        } else {
            // The vault verifies the sealed slot and readback before returning.
            self.vault.write(slot, &raw)?;
        }
        Ok(expected)
    }

    pub fn commit(&mut self, meta: &Meta) -> Result<()> {
        if self.memory.is_none() { self.vault.commit(meta)?; }
        Ok(())
    }

    pub fn remove(&mut self, slot: usize) {
        if let Some(m) = &mut self.memory { m[slot] = None }
        else if self.vault.held() { self.vault.remove(slot) }
    }
}

const FILE: &str = "installed-v1.json";

fn checked_pair(raw: &[u8]) -> Result<EcdsaKeyPair> {
    let key = pair(raw)?;
    key.sign(&SystemRandom::new(), b"omalang-installed-v1 slot check").map_err(|_|fail("locked"))?;
    Ok(key)
}

const SLOTS: [&str; 2] = ["slot-0.cred", "slot-1.cred"];
const PREFIX: [&[u8]; 2] = [b"omalang-installed-v1-0\0", b"omalang-installed-v1-1\0"];
const PLAIN_MAX: usize = 1024;
const PIPE_MAX: usize = 16 * 1024;
const BLOB_MAX: usize = 8192;

// v262 HOST_AND_TPM2_HMAC[_WITH_PK]_SCOPED_PINNED_SRK. Automatic
// selection can silently fall back to host-only, even for --user.
fn check_kind(blob: &[u8]) -> Result<()> {
    if !(17..=BLOB_MAX).contains(&blob.len()) { return Err(locked()) }
    match u128::from_be_bytes(blob[..16].try_into().unwrap()) {
        0x2a1f877a4275431ab3f9ed1f5d8f6601 | 0x16e492949f94400286758f94b7c52bc7 => Ok(()),
        _ => Err(locked()),
    }
}

fn decode_blob(mut encoded: Bytes) -> Result<Bytes> {
    encoded.retain(|b| !matches!(b, b'\r' | b'\n'));
    let mut blob = Zeroizing::new(vec![0; BLOB_MAX]);
    let n = STANDARD.decode_slice(&encoded, &mut blob).map_err(|_| locked())?;
    blob.truncate(n);
    if Zeroizing::new(STANDARD.encode(&blob)).as_bytes() != encoded.as_slice() { return Err(locked()) }
    check_kind(&blob)?;
    Ok(blob)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum OpKind { Seal, Open }

// Keep the process handle private to its adapter. The supervisor owns both
// pipes, deadlines, cancellation, exit checks and all framing in tests too.
pub(super) struct Pipes {
    pub stdin: Box<dyn Write + Send>,
    pub stdout: Box<dyn Read + Send>,
    pub wait: Box<dyn FnMut(bool) -> io::Result<Option<bool>>>,
}

pub(super) trait Pipe {
    fn now(&self) -> Instant { Instant::now() }
    fn uid(&self) -> io::Result<u32> { Ok(fs::metadata("/proc/self")?.uid()) }
    fn run_creds(&self, op: OpKind, slot: usize) -> Result<Pipes>;
}

pub(super) struct System;
impl Pipe for System {
    fn run_creds(&self, op: OpKind, slot: usize) -> Result<Pipes> {
        let args: &[&str] = match (op, slot) {
            (OpKind::Seal, 0) => &["--user", "--no-ask-password", "--name=omalang-installed-v1-0", "encrypt", "-", "-"],
            (OpKind::Seal, 1) => &["--user", "--no-ask-password", "--name=omalang-installed-v1-1", "encrypt", "-", "-"],
            (OpKind::Open, 0) => &["--user", "--no-ask-password", "--name=omalang-installed-v1-0", "--newline=no", "decrypt", "-", "-"],
            (OpKind::Open, 1) => &["--user", "--no-ask-password", "--name=omalang-installed-v1-1", "--newline=no", "decrypt", "-", "-"],
            _ => return Err(locked()),
        };
        let mut child = std::process::Command::new("/usr/bin/systemd-creds")
            .args(args)
            .env_clear()
            .current_dir("/")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn().map_err(|_| locked())?;
        Ok(Pipes {
            stdin: Box::new(child.stdin.take().unwrap()),
            stdout: Box::new(child.stdout.take().unwrap()),
            wait: Box::new(move |stop| {
                if stop {
                    let _ = child.kill();
                    child.wait().map(|s| Some(s.success()))
                } else {
                    child.try_wait().map(|s| s.map(|s| s.success()))
                }
            }),
        })
    }
}

// Read one byte past the cap without growing or copying a private buffer.
fn drain(mut reader: impl Read, max: usize) -> Result<Bytes> {
    let mut out = Zeroizing::new(vec![0; max + 1]);
    let mut used = 0;
    while used <= max {
        let n = reader.read(&mut out[used..]).map_err(|_| locked())?;
        if n == 0 {
            out.truncate(used);
            return Ok(out)
        }
        used += n;
    }
    Err(locked())
}

pub(super) struct Store<P> {
    profile: Arc<profile_lock::Profile>,
    barred: Box<dyn Fn() -> bool>,
    pipe: P,
}

impl Store<System> {
    pub fn new(profile: Arc<profile_lock::Profile>, barred: impl Fn() -> bool + 'static) -> Self {
        Self::with_pipe(profile, barred, System)
    }
}

impl<P: Pipe> Store<P> {
    pub fn with_pipe(profile: Arc<profile_lock::Profile>, barred: impl Fn() -> bool + 'static, pipe: P) -> Self {
        Self { profile, barred: Box::new(barred), pipe }
    }

    fn check(&self) -> Result<()> {
        if (self.barred)() { return Err(fail("changed")) }
        Ok(())
    }

    fn active(&self, deadline: Instant) -> Result<()> {
        self.check()?;
        if self.now() >= deadline { return Err(locked()) }
        Ok(())
    }

    fn exchange(&self, op: OpKind, slot: usize, input: &[u8], by: Option<Instant>) -> Result<Bytes> {
        let deadline = by.unwrap_or_else(|| self.now() + Duration::from_secs(5));
        let (send, receive) = match op {
            OpKind::Seal => (PLAIN_MAX, PIPE_MAX),
            OpKind::Open => (PIPE_MAX, PLAIN_MAX),
        };
        if input.len() > send || !matches!(self.pipe.uid(), Ok(1..)) { return Err(locked()) }
        self.active(deadline)?;
        let Pipes { mut stdin, stdout, mut wait } = self.pipe.run_creds(op, slot)?;
        thread::scope(|scope| {
            // Kill before joining a blocked reader or writer, including on
            // failure to start the other thread. Dropping stdin sends EOF.
            let result = (|| {
                self.active(deadline)?;
                let writer = thread::Builder::new().spawn_scoped(scope, move || stdin.write_all(input))
                    .map_err(|_| locked())?;
                let reader = thread::Builder::new().spawn_scoped(scope, move || drain(stdout, receive))
                    .map_err(|_| locked())?;
                let mut writer = Some(writer);
                let mut reader = Some(reader);
                let mut output = None;
                loop {
                    self.active(deadline)?;
                    if writer.as_ref().is_some_and(|t| t.is_finished()) {
                        writer.take().unwrap().join().map_err(|_| locked())?.map_err(|_| locked())?;
                    }
                    if reader.as_ref().is_some_and(|t| t.is_finished()) {
                        output = Some(reader.take().unwrap().join().map_err(|_| locked())??);
                    }
                    if writer.is_none() && output.is_some() {
                        match wait(false).map_err(|_| locked())? {
                            Some(true) => return Ok(output.unwrap()),
                            Some(false) => return Err(locked()),
                            None => (),
                        }
                    }
                    thread::sleep(Duration::from_millis(2));
                }
            })();
            if result.is_err() { let _ = wait(true); }
            self.active(deadline)?;
            result
        })
    }

    fn unseal(&self, slot: usize, blob: &[u8], by: Option<Instant>) -> Result<Bytes> {
        check_kind(blob)?;
        let encoded = Zeroizing::new(STANDARD.encode(blob));
        let plain = self.exchange(OpKind::Open, slot, encoded.as_bytes(), by)?;
        let raw = plain.strip_prefix(PREFIX[slot]).ok_or_else(locked)?;
        Ok(Zeroizing::new(raw.to_vec()))
    }

    fn unused(&self, slot: usize) -> Result<()> {
        if !self.held() { return Err(locked()) }
        let m = self.load()?;
        if m.mode == Mode::Rotating || m.mode == Mode::Ready && m.slot == slot { return Err(locked()) }
        Ok(())
    }

    fn existing(&self, name: &str) -> Result<Option<fs::File>> {
        match fs::symlink_metadata(self.profile.path(name)) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Ok(m) if m.is_file() => self.profile.file(name, false, false).map(Some).map_err(|_| locked()),
            _ => Err(locked()),
        }
    }

    fn unlink(&self, name: &str) -> Result<()> {
        if !self.held() { return Err(locked()) }
        if self.existing(name)?.is_some() {
            step(name, "cleanup")?;
            fs::remove_file(self.profile.path(name)).map_err(|_| locked())?;
            step(name, "unlink")?;
            self.profile.dir.sync_all().map_err(|_| locked())?;
            step(name, "cleanup-sync")?;
        }
        Ok(())
    }

    // Only the serialized lock holder can install a file. Revalidate the
    // target just before rename. Denials must run with the admission bar up.
    fn install(&self, name: &str, tmp: &str, bytes: &[u8], denial: bool) -> Result<()> {
        if !denial { self.check()? }
        let mut f = self.profile.file(tmp, true, true).map_err(|_| storage())?;
        step(name, "create")?;
        f.write_all(bytes).map_err(|_| storage())?;
        step(name, "write")?;
        f.sync_all().map_err(|_| storage())?;
        step(name, "sync")?;
        if self.existing(name).map_err(|_| storage())?.is_some() && name != FILE { return Err(storage()) }
        let check = self.profile.file(tmp, false, false).map_err(|_| storage())?;
        if check.metadata().map_err(|_| storage())?.ino() != f.metadata().map_err(|_| storage())?.ino() {
            return Err(storage())
        }
        if !denial { self.check()? }
        fs::rename(self.profile.path(tmp), self.profile.path(name)).map_err(|_| storage())?;
        step(name, "rename")?;
        self.profile.dir.sync_all().map_err(|_| storage())?;
        step(name, "directory-sync")?;
        if !denial { self.check()? }
        Ok(())
    }
}

fn storage() -> Failure { fail("storage") }
fn locked() -> Failure { fail("locked") }

impl<P: Pipe> Vault for Store<P> {
    fn now(&self) -> Instant { self.pipe.now() }
    fn held(&self) -> bool { self.profile.held() }

    fn clean_temps(&self) {
        if !self.held() { return }
        let Ok(entries) = fs::read_dir(self.profile.path(".")) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.strip_prefix(".installed-").is_some_and(uuid)
                || [".slot-0-", ".slot-1-"].iter().any(|prefix| {
                    name.strip_prefix(prefix).and_then(|s| s.strip_suffix(".tmp")).is_some_and(uuid)
                })
            {
                let _ = self.unlink(name);
            }
        }
    }

    fn load(&self) -> Result<Meta> {
        let Some(f) = self.existing(FILE).map_err(|_| storage())? else { return Ok(Meta::erased()) };
        let mut bytes = Vec::new();
        f.take(2049).read_to_end(&mut bytes).map_err(|_| storage())?;
        let meta: Meta = serde_json::from_slice(&bytes).map_err(|_| storage())?;
        // Option fields are nullable but cannot be omitted.
        if bytes.len()>2048 || !meta.valid() || serde_json::from_slice::<Value>(&bytes)
            .ok().as_ref().and_then(Value::as_object).map(|m|m.len()) != Some(6)
        { return Err(storage()) }
        // Never consult a legacy store. An ambiguous pre-chip profile needs
        // inspection, not an automatic missing-key denial or replacement.
        if matches!(meta.mode, Mode::Ready | Mode::Rotating)
            && !matches!(fs::symlink_metadata(self.profile.path("approved-collection")), Err(e) if e.kind() == ErrorKind::NotFound)
            && SLOTS.iter().all(|s| matches!(fs::symlink_metadata(self.profile.path(s)), Err(e) if e.kind() == ErrorKind::NotFound))
        { return Err(storage()) }
        Ok(meta)
    }

    fn commit(&mut self, meta: &Meta) -> Result<()> {
        if !self.held() || !meta.valid() { return Err(storage()) }
        self.load()?;
        let tmp = format!(".installed-{}", generation());
        let bytes = serde_json::to_vec(meta).map_err(|_| storage())?;
        self.install(FILE, &tmp, &bytes, matches!(meta.mode, Mode::Erased | Mode::Disconnected))?;
        if self.load()? != *meta { return Err(storage()) }
        step(FILE, "readback")
    }

    fn read(&self, slot: usize, deadline: Option<Instant>) -> Result<Bytes> {
        if !self.held() { return Err(locked()) }
        let f = self.existing(SLOTS[slot])?.ok_or_else(|| fail("proof-failed"))?;
        let blob = drain(f, BLOB_MAX)?;
        self.unseal(slot, &blob, deadline)
    }

    fn write(&mut self, slot: usize, key: &[u8]) -> Result<()> {
        self.unused(slot)?;
        let name = SLOTS[slot];
        let expected = public(&pair(key)?);
        let mut message = Zeroizing::new(Vec::with_capacity(PREFIX[slot].len() + key.len()));
        message.extend_from_slice(PREFIX[slot]);
        message.extend_from_slice(key);
        let blob = decode_blob(self.exchange(OpKind::Seal, slot, &message, None)?)?;
        let raw = self.unseal(slot, &blob, None)?;
        if raw.as_slice() != key || public(&checked_pair(&raw)?) != expected { return Err(locked()) }

        self.check()?;
        self.unused(slot)?;
        self.unlink(name)?;
        let tmp = format!(".slot-{slot}-{}.tmp", generation());
        self.install(name, &tmp, &blob, false)?;
        let file = self.existing(name)?.ok_or_else(locked)?;
        if drain(file, BLOB_MAX)? != blob { return Err(storage()) }
        step(name, "readback")?;
        self.check()
    }

    fn remove(&mut self, slot: usize) {
        if self.unused(slot).is_ok() { let _ = self.unlink(SLOTS[slot]); }
    }
}

#[cfg(not(test))]
fn step(_: &str, _: &str) -> Result<()> { Ok(()) }

#[cfg(test)]
use super::tests::step;
