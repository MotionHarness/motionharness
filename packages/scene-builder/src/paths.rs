use anyhow::{Context, Result};
use std::{
    io,
    path::{Path, PathBuf},
};

pub fn simplified(path: &Path) -> PathBuf {
    let simplified = dunce::simplified(path);
    #[cfg(windows)]
    if let Some(std::path::Component::Prefix(prefix)) = simplified.components().next() {
        if matches!(prefix.kind(), std::path::Prefix::VerbatimUNC(_, _)) {
            if let Some(text) = simplified.to_str() {
                let unc = format!(r"\\{}", &text[8..]);
                if unc.encode_utf16().count() < 248 {
                    return PathBuf::from(unc);
                }
            }
        }
    }
    simplified.to_path_buf()
}

pub fn canonicalize(path: &Path) -> io::Result<PathBuf> {
    Ok(simplified(&dunce::canonicalize(path)?))
}

pub fn module_path(path: &Path) -> Result<String> {
    simplified(path)
        .to_str()
        .context("Expected UTF-8 module path")
        .map(str::to_owned)
}

pub fn strip_within(path: &Path, root: &Path) -> Option<PathBuf> {
    if let Ok(relative) = path.strip_prefix(root) {
        return Some(relative.to_path_buf());
    }
    #[cfg(windows)]
    if let (Ok(verbatim_path), Ok(verbatim_root)) =
        (std::fs::canonicalize(path), std::fs::canonicalize(root))
    {
        if let Ok(relative) = verbatim_path.strip_prefix(&verbatim_root) {
            return Some(relative.to_path_buf());
        }
    }
    None
}

pub fn is_within(path: &Path, root: &Path) -> bool {
    strip_within(path, root).is_some()
}

pub fn portable_relative(path: &Path, root: &Path) -> Option<String> {
    strip_within(path, root).map(|relative| {
        relative
            .components()
            .map(|component| component.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_relative_uses_forward_slashes_and_rejects_outside_paths() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = canonicalize(dir.path())?;
        let nested = root.join("src").join("styles").join("card.module.css");
        std::fs::create_dir_all(nested.parent().unwrap())?;
        std::fs::write(&nested, ".card { color: red; }\n")?;
        let canonical = canonicalize(&nested)?;
        assert_eq!(
            portable_relative(&canonical, &root).as_deref(),
            Some("src/styles/card.module.css")
        );
        let outside = tempfile::tempdir()?;
        assert!(!is_within(&canonicalize(outside.path())?, &root));
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn simplifies_windows_verbatim_drive_and_unc_paths() -> Result<()> {
        for (input, expected) in [
            (r"\\?\C:\中文 space\scene.js", r"C:\中文 space\scene.js"),
            (r"\\?\UNC\server\share\scene.js", r"\\server\share\scene.js"),
            (r"C:\project\scene.js", r"C:\project\scene.js"),
        ] {
            assert_eq!(module_path(Path::new(input))?, expected);
        }
        let long_path = format!(r"\\?\C:\{}", "a".repeat(260));
        assert_eq!(module_path(Path::new(&long_path))?, long_path);
        Ok(())
    }
}
