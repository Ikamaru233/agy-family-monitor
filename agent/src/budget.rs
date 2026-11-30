use crate::{config::Config, uploader::Api};
use agy_usage_core::normalizer::Pseudonymizer;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const HOOK: &str = "agy-family-budget";
fn path(home: &Path) -> PathBuf {
    home.join(".gemini/config/hooks.json")
}

// Read only the four metadata fields needed for a decision; serde discards prompt and file paths.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Invocation {
    conversation_id: String,
    invocation_num: u64,
    initial_num_steps: u64,
    model_name: String,
}
impl Invocation {
    fn payload(&self, pseudonyms: &Pseudonymizer) -> Value {
        let model = self.model_name.trim().to_ascii_lowercase();
        let family = if model.starts_with("gemini") {
            "gemini"
        } else if ["claude", "gpt", "o3"].iter().any(|s| model.starts_with(s)) {
            "3p"
        } else {
            "unknown"
        };
        json!({"request_key":pseudonyms.invocation_key(&self.conversation_id,self.invocation_num,self.initial_num_steps),
               "session_key":pseudonyms.session_key(&self.conversation_id),"first_step":self.initial_num_steps,"family":family})
    }
}
fn blocked(message: &str) -> Value {
    json!({"terminationBehavior":"terminate","injectSteps":[{"errorMessage":{"userMessage":message}}]})
}
async fn decision(dir: &Path, pre: bool) -> Result<Value, ()> {
    let mut input = Vec::new();
    std::io::stdin()
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut input)
        .map_err(|_| ())?;
    if input.len() > 4 * 1024 * 1024 {
        return Err(());
    }
    let invocation: Invocation = serde_json::from_slice(&input).map_err(|_| ())?;
    if invocation.conversation_id.is_empty() || invocation.conversation_id.len() > 512 {
        return Err(());
    }
    let config = Config::load(dir).map_err(|_| ())?;
    let credentials = config.credentials().map_err(|_| ())?.ok_or(())?;
    let pseudonyms = Pseudonymizer::new(&credentials.key().map_err(|_| ())?).map_err(|_| ())?;
    let body = invocation.payload(&pseudonyms);
    let api = Api::new(&config.api_base_url).map_err(|_| ())?;
    if !pre {
        api.budget(
            &credentials,
            "api/v1/agent/budget/finish",
            &json!({"request_key":body["request_key"]}),
        )
        .await
        .map_err(|_| ())?;
        return Ok(json!({}));
    }
    let reply = api
        .budget(&credentials, "api/v1/agent/budget/check", &body)
        .await
        .map_err(|_| ())?;
    if !reply["allow"].as_bool().ok_or(())? {
        return Ok(blocked(
            reply["message"].as_str().unwrap_or("家庭预算已用完。"),
        ));
    }
    if reply["warning"].as_bool() == Some(true) {
        let message = reply["message"]
            .as_str()
            .unwrap_or("家庭预算已达到提醒线。");
        eprintln!("{message}");
        // In GUI clients stderr is often hidden. Limit desktop notices to one per five minutes.
        let stamp = dir.join("budget-warning");
        let recent = stamp
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age.as_secs() < 300);
        if config.notifications_enabled
            && !recent
            && crate::windows::toast::show("family-budget", message).is_ok()
        {
            let _ = fs::write(stamp, []);
        }
    }
    Ok(json!({}))
}
pub async fn invoke(dir: &Path, pre: bool) -> bool {
    let result = decision(dir, pre).await.unwrap_or_else(|()| {
        if pre {
            blocked("家庭预算服务暂不可用，请检查设备绑定及网络后重试。")
        } else {
            json!({})
        }
    });
    println!("{result}");
    true
}

fn command(exe: &Path, dir: &Path, action: &str) -> Result<String, &'static str> {
    // Encode fixed arguments so spaces, quotes or shell metacharacters in Windows paths stay literal.
    let quote = |p: &Path| {
        p.to_str()
            .map(|s| s.replace('\'', "''"))
            .ok_or("钩子路径无效")
    };
    let dir = std::path::absolute(dir).map_err(|_| "无法定位客户端数据目录")?;
    let script = format!(
        "& '{}' {} --data-dir '{}'",
        quote(exe)?,
        action,
        quote(&dir)?
    );
    let bytes: Vec<_> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    Ok(format!(
        "pwsh -NoLogo -NoProfile -NonInteractive -EncodedCommand {}",
        STANDARD.encode(bytes)
    ))
}
fn definition(exe: &Path, dir: &Path) -> Result<Value, &'static str> {
    Ok(
        json!({"PreInvocation":[{"type":"command","command":command(exe,dir,"--budget-check")?,"timeout":15}],
              "PostInvocation":[{"type":"command","command":command(exe,dir,"--budget-finish")?,"timeout":15}]}),
    )
}
fn target(dir: &Path) -> Result<PathBuf, &'static str> {
    let installed = dir.join("AgyFamilyMonitor.exe");
    if installed.is_file() {
        Ok(installed)
    } else {
        std::env::current_exe().map_err(|_| "无法定位客户端程序")
    }
}
pub fn status(home: &Path, dir: &Path) -> &'static str {
    let bytes = match fs::read(path(home)) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return "missing",
        Err(_) => return "unknown",
    };
    let Ok(mut v) = serde_json::from_slice::<Value>(&bytes) else {
        return "unknown";
    };
    let Some(entry) = v.get_mut(HOOK) else {
        return "missing";
    };
    if entry.get("enabled") == Some(&Value::Bool(false)) {
        return "disabled";
    }
    let Ok(expected) = target(dir).and_then(|exe| definition(&exe, dir)) else {
        return "unknown";
    };
    if let Some(entry) = entry.as_object_mut() {
        entry.remove("enabled");
    }
    if *entry == expected {
        "configured"
    } else {
        "unknown"
    }
}
pub fn configure(home: &Path, dir: &Path, enabled: bool) -> Result<(), &'static str> {
    let file = path(home);
    let mut v: Value = match fs::read(&file) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "现有 hooks.json 无法解析，已保留原文件")?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(_) => return Err("无法读取 hooks.json"),
    };
    let hooks = v.as_object_mut().ok_or("hooks.json 顶层必须是对象")?;
    if !enabled && !hooks.contains_key(HOOK) {
        return Ok(());
    }
    let mut entry = definition(&target(dir)?, dir)?;
    entry["enabled"] = Value::Bool(enabled);
    hooks.insert(HOOK.to_string(), entry);
    fs::create_dir_all(file.parent().ok_or("钩子目录无效")?).map_err(|_| "无法创建钩子目录")?;
    // Use a unique, exclusive temp file to avoid truncated writes and preserve other hook entries.
    let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
    let mut output = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp)
        .map_err(|_| "无法创建钩子临时文件")?;
    use std::io::Write;
    let result = (|| {
        output
            .write_all(&serde_json::to_vec_pretty(&v).map_err(|_| "配置序列化失败")?)
            .and_then(|_| output.sync_all())
            .map_err(|_| "无法写入钩子配置")?;
        drop(output);
        crate::windows::replace_file(&tmp, &file)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn privacy_and_stable_identity() {
        let x:Invocation=serde_json::from_value(json!({"conversationId":"private-session","invocationNum":0,"initialNumSteps":3,"modelName":"Claude Sonnet","lastUserInput":"PRIVATE prompt","workspacePaths":["secret/path"]})).unwrap();
        let p = Pseudonymizer::new(&[7u8; 32]).unwrap();
        let body = x.payload(&p);
        assert_eq!(body["family"], "3p");
        assert_eq!(body["session_key"], p.session_key("private-session"));
        assert_eq!(body.as_object().unwrap().len(), 4);
        assert!(!body.to_string().contains("private-session"));
        assert_eq!(blocked("test")["terminationBehavior"], "terminate");
    }
    #[test]
    fn merges_and_detects_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let file = path(home);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, r#"{"other":{"enabled":true}}"#).unwrap();
        configure(home, home, true).unwrap();
        assert_eq!(status(home, home), "configured");
        configure(home, home, false).unwrap();
        assert_eq!(status(home, home), "disabled");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&file).unwrap()).unwrap()["other"]["enabled"],
            true
        );
    }
}
