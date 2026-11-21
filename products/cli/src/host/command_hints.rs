//! Copyable recovery commands. Suggestions never execute commands or reserve outputs.
use anyhow::{bail, Context, Result};
use std::{fs, path::{Path, PathBuf}};

fn executable() -> String {
    std::env::current_exe().map(|path| path.display().to_string()).unwrap_or_else(|_| "mh".into())
}

fn quote_posix(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn quote_powershell(value: &str) -> String {
    let mut quoted = String::with_capacity(value.len() + 2);
    quoted.push('\'');
    for ch in value.chars() {
        quoted.push(ch);
        // PowerShell accepts typographic single quotes as string delimiters too.
        if matches!(ch, '\'' | '‘' | '’' | '‚' | '‛') { quoted.push(ch); }
    }
    quoted.push('\'');
    quoted
}

pub(super) fn studio_open_retry(directory: &Path, local_only: bool) -> String {
    let path = directory.to_string_lossy();
    let quoted = if cfg!(windows) { quote_powershell(&path) } else { quote_posix(&path) };
    let flag = if local_only { " --local-only" } else { "" };
    format!("mh open --browser{flag} {quoted}")
}

// Start-Process passes this command line directly to the native executable.
// This avoids PowerShell 5/7 differences in native JSON argument forwarding.
fn quote_windows_argument(value: &str) -> String {
    let mut result = String::from("\"");
    let mut backslashes = 0;
    for ch in value.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else {
            result.extend(std::iter::repeat_n('\\', if ch == '"' { backslashes * 2 + 1 } else { backslashes }));
            backslashes = 0;
            result.push(ch);
        }
    }
    result.extend(std::iter::repeat_n('\\', backslashes * 2));
    result.push('"');
    result
}

fn command_for_shell(program: &str, arguments: &[String], windows: bool) -> String {
    if windows {
        let arguments = arguments.iter().map(|value| quote_windows_argument(value)).collect::<Vec<_>>().join(" ");
        // Wait for the CLI itself, not the daemon descendants started on demand.
        format!("$mhProcess = Start-Process -FilePath {} -ArgumentList {} -NoNewWindow -PassThru -ErrorAction Stop; $null = $mhProcess.Handle; $mhProcess.WaitForExit(); if ($mhProcess.ExitCode -ne 0) {{ throw \"MotionHarness exited with code $($mhProcess.ExitCode)\" }}",
            quote_powershell(program), quote_powershell(&arguments))
    } else {
        std::iter::once(quote_posix(program)).chain(arguments.iter().map(|value| quote_posix(value))).collect::<Vec<_>>().join(" ")
    }
}

fn command(arguments: &[String]) -> String {
    let mut arguments = arguments.to_vec();
    if crate::cli::text_output_enabled() {
        arguments.extend(["--output-format".into(), "text".into()]);
    }
    command_for_shell(&executable(), &arguments, cfg!(windows))
}

fn unused_output(path: &Path) -> Result<PathBuf> {
    let available = |path: &Path| match fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error).with_context(|| format!("Inspect output {}", path.display())),
    };
    if available(path)? { return Ok(path.to_owned()); }
    let stem = path.file_stem().context("Output filename required")?.to_string_lossy();
    let extension = path.extension().map(|value| format!(".{}", value.to_string_lossy())).unwrap_or_default();
    for number in 2..=1000 {
        let next = path.with_file_name(format!("{stem}-{number}{extension}"));
        if available(&next)? { return Ok(next); }
    }
    bail!("No unused output filename found; choose a new output path")
}

pub fn render_retry(root: &Path, destination: &Path, arguments: &[String]) -> Result<String> {
    let target = unused_output(destination)?;
    let mut next = vec!["render".into(), target.display().to_string(), "--project".into(), root.display().to_string()];
    if let Some(options) = arguments.get(1) {
        next.extend(["--json".into(), options.clone()]);
    }
    // Keep explicit --owner and any future render options after the JSON payload.
    next.extend(arguments.iter().skip(2).cloned());
    Ok(command(&next))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn output_suggestions_skip_files_directories_and_dangling_links() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let original = directory.path().join("clip.mp4");
        fs::write(&original, b"original")?;
        fs::create_dir(directory.path().join("clip-2.mp4"))?;
        #[cfg(unix)]
        std::os::unix::fs::symlink("missing", directory.path().join("clip-3.mp4"))?;
        let expected = if cfg!(unix) { "clip-4.mp4" } else { "clip-3.mp4" };
        assert_eq!(unused_output(&original)?, directory.path().join(expected));
        assert_eq!(fs::read(original)?, b"original");
        assert!(!directory.path().join(expected).exists());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn posix_command_preserves_json_paths_and_owner_without_shell_expansion() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let marker = directory.path().join("must-not-exist");
        let arguments = vec![
            "render".into(), format!("片段 ' $(touch {}) $HOME.mp4", marker.display()),
            "--project".into(), "project with 'quote'".into(),
            "--json".into(), r#"{"start":0.2,"duration":0.4,"width":64,"metadata":"quote ' slash \\ $HOME"}"#.into(),
            "--owner".into(), "author's task".into(),
        ];
        let shell = command_for_shell("printf", &std::iter::once("%s\\0".into()).chain(arguments.iter().cloned()).collect::<Vec<_>>(), false);
        let result = Command::new("sh").args(["-c", &shell]).output()?;
        assert!(result.status.success());
        let actual = result.stdout.split(|byte| *byte == 0).filter(|part| !part.is_empty()).map(|part| std::str::from_utf8(part).unwrap()).collect::<Vec<_>>();
        assert_eq!(actual, arguments.iter().map(String::as_str).collect::<Vec<_>>());
        assert!(!marker.exists());
        Ok(())
    }

    #[test]
    fn powershell_passes_native_json_quotes_and_trailing_backslashes() {
        assert_eq!(quote_powershell(r"C:\中文 project’s & assets"), r"'C:\中文 project’’s & assets'");
        assert_eq!(quote_windows_argument(r#"C:\project path\"#), "\"C:\\project path\\\\\"");
        assert_eq!(quote_windows_argument(r#"{"name":"a\"b","path":"C:\\x"}"#), r#""{\"name\":\"a\\\"b\",\"path\":\"C:\\x\"}""#);
        let command = command_for_shell(r#"C:\Program Files\author's\MotionHarness.exe"#,
            &["render".into(), r#"C:\片段\film.mp4"#.into(), "--json".into(), r#"{"start":0.2,"owner":"author's task"}"#.into()], true);
        assert!(command.contains("-FilePath 'C:\\Program Files\\author''s\\MotionHarness.exe'"));
        assert!(command.contains(r#"\"owner\":\"author''s task\""#));
        assert!(command.contains("-NoNewWindow -PassThru -ErrorAction Stop"));
        // Without a cached handle, -NoNewWindow processes report no exit code.
        assert!(command.contains("$null = $mhProcess.Handle; $mhProcess.WaitForExit()"));
        assert!(!command.contains(" -Wait "));
        assert!(command.contains("$mhProcess.ExitCode -ne 0"));
    }

    #[test]
    fn retry_keeps_request_and_owner_and_only_changes_the_output_path() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let output = directory.path().join("clip.wav");
        fs::write(&output, b"old audio")?;
        let request = r#"{"start":0.125,"duration":0.25,"format":"wav","width":64,"height":48}"#;
        let retry = render_retry(directory.path(), &output,
            &["clip.wav".into(), request.into(), "--owner".into(), "same-task".into()])?;
        assert!(retry.contains("clip-2.wav"));
        assert!(retry.contains("--project"));
        assert!(retry.contains("same-task"));
        assert!(!directory.path().join("clip-2.wav").exists());
        assert_eq!(fs::read(&output)?, b"old audio");
        Ok(())
    }
}
