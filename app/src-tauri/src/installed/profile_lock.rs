//! One descriptor per process. Pin the directory as well, so replacing a
//! pathname cannot redirect later metadata writes to a different profile.
use std::{
    fs::{ self, DirBuilder, File, OpenOptions, TryLockError },
    io::{ self, ErrorKind },
    os::unix::{ fs::{ DirBuilderExt, MetadataExt, OpenOptionsExt }, io::AsRawFd },
    path::{ Path, PathBuf },
};

pub(super) struct Profile {
    pub dir: File,
    lock: Option<File>,
}

fn private(file: &File, directory: bool) -> io::Result<()> {
    let m = file.metadata()?;
    if m.uid() != fs::metadata("/proc/self")?.uid()
         || m.mode() & 0o7777 != if directory { 0o700 } else { 0o600 }
         || !(if directory { m.is_dir() } else { m.is_file() && m.nlink() == 1 })
    {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

// Linux O_NOFOLLOW. Only the pinned directory's own proc descriptor is followed.
const NOFOLLOW: i32 = 0o400000;
impl Profile {
    pub fn open(root: &Path) -> Result<Self, &'static str> {
        Self::acquire(root).map_err(|e| if e.kind() == ErrorKind::WouldBlock { "busy" } else { "storage" })
    }

    fn acquire(root: &Path) -> io::Result<Self> {
        let path = root.join("installed");
        if !root.is_absolute() { return Err(ErrorKind::InvalidInput.into()); }
        for parent in path.ancestors() {
            match fs::symlink_metadata(parent) {
                Ok(m) if m.is_dir() => (),
                Err(e) if e.kind() == ErrorKind::NotFound => (),
                _ => return Err(ErrorKind::PermissionDenied.into()),
            }
        }
        DirBuilder::new().recursive(true).mode(0o700).create(&path)?;
        let dir = File::options().read(true).custom_flags(NOFOLLOW).open(&path)?;
        private(&dir, true)?;
        let mut profile = Self { dir, lock: None };
        let lock = profile.file("installed.lock", true, false)?;
        match lock.try_lock() {
            Ok(()) => profile.lock = Some(lock),
            Err(TryLockError::WouldBlock) => return Err(ErrorKind::WouldBlock.into()),
            Err(TryLockError::Error(e)) if e.kind() == ErrorKind::Unsupported || e.raw_os_error() == Some(38) => (),
            Err(TryLockError::Error(e)) => return Err(e),
        }
        Ok(profile)
    }

    pub fn held(&self) -> bool { self.lock.is_some() }
    pub fn path(&self, name: &str) -> PathBuf {
        PathBuf::from(format!("/proc/self/fd/{}", self.dir.as_raw_fd())).join(name)
    }

    pub fn file(&self, name: &str, create: bool, new: bool) -> io::Result<File> {
        let file = OpenOptions::new().read(true).write(create).create(create).create_new(new)
            .mode(0o600).custom_flags(NOFOLLOW | 0o4000).open(self.path(name))?;
        private(&file, false)?;
        Ok(file)
    }
}
