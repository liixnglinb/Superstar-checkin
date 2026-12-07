#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Serialize)]
struct CourseRow {
    time: String,
    name: String,
}

#[tauri::command]
async fn read_timetable(port: u16, token: String, weekday: u8) -> Result<Vec<CourseRow>, String> {
    if port == 0 || weekday > 6 {
        return Err("课表连接参数无效。".into());
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "无法初始化本机课表连接。")?;
    let mut request = client.get(format!("http://127.0.0.1:{port}/api/timetable"));
    if !token.is_empty() {
        request = request.bearer_auth(token);
    }
    let mut response = request.send().await.map_err(|_| "本机课表服务未启动或端口不正确。")?;
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err("课表授权失败，请核对本机控制台令牌。".into()),
        _ => return Err("本机服务没有返回课表。".into()),
    }
    let mut body = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|_| "读取课表失败。")? {
        if body.len() + part.len() > 1_000_000 {
            return Err("课表响应超过允许大小。".into());
        }
        body.extend_from_slice(&part);
    }
    let data: Value = serde_json::from_slice(&body).map_err(|_| "本机服务返回了无效的课表数据。")?;
    let Some(table) = data.get("table").and_then(Value::as_object) else {
        return Err("本机服务的课表数据格式不兼容。".into());
    };
    let slots = data.get("slots").and_then(Value::as_array);
    let courses = data.get("courses").and_then(Value::as_array);
    let mut rows = Vec::new();
    if let Some(items) = table.get(&weekday.to_string()).and_then(Value::as_array) {
        for (index, item) in items.iter().take(8).enumerate() {
            let Some(key) = item.as_str().filter(|key| !key.is_empty()) else { continue };
            let course = courses.and_then(|list| list.iter().find(|c| c.get("courseId").and_then(Value::as_str) == Some(key)));
            let name = course.and_then(|c| c.get("courseName").and_then(Value::as_str)).unwrap_or("课程");
            let time = slots.and_then(|list| list.get(index)).and_then(|slot| {
                Some(format!("{}–{}", slot.get("startText")?.as_str()?, slot.get("endText")?.as_str()?))
            }).unwrap_or_else(|| format!("第 {} 节", index + 1));
            rows.push(CourseRow { time, name: name.chars().take(120).collect() });
        }
    }
    Ok(rows)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![read_timetable])
        .run(tauri::generate_context!())
        .expect("could not launch Superstar workspace");
}
