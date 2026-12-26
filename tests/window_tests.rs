use lite_note_lib::window_manager::{
    normalize_open_query, parse_shortcut, DeferredReveal, GateKind, HomeSession, OpenRequest,
    RevealGate, RevealTimeout, SpotlightSession, TrayClickGate,
};
use tauri_plugin_global_shortcut::{Code, Modifiers};

#[test]
fn parse_default_shortcut() {
    let s = parse_shortcut("Ctrl+Alt+K").unwrap();
    assert_eq!(s.mods, Modifiers::CONTROL | Modifiers::ALT);
    assert_eq!(s.key, Code::KeyK);
}

#[test]
fn parse_custom_shortcut_with_shift() {
    let s = parse_shortcut("Ctrl + Shift + J").unwrap();
    assert_eq!(s.mods, Modifiers::CONTROL | Modifiers::SHIFT);
    assert_eq!(s.key, Code::KeyJ);
}

#[test]
fn reject_invalid_shortcuts() {
    assert!(parse_shortcut("K").is_err(), "缺少修饰键应拒绝");
    assert!(parse_shortcut("Ctrl+X").is_err(), "不支持的主键应拒绝");
    assert!(parse_shortcut("").is_err());
}

#[test]
fn cancel_search_restores_main_only_when_it_was_visible() {
    // 主窗口原本可见：搜索窗弹出时藏起它，取消搜索应要求还原
    let mut s = SpotlightSession::new();
    s.main_hidden_for_search(true);
    assert!(s.cancel_search(), "主窗口原本可见时，取消搜索必须还原主窗口");
    assert!(!s.cancel_search(), "还原只应发生一次");
}

#[test]
fn cancel_search_keeps_tray_state_when_main_already_hidden() {
    // 主窗口原本就在托盘里（不可见）：取消搜索不应把主窗口意外弹出来
    let mut s = SpotlightSession::new();
    s.main_hidden_for_search(false);
    assert!(!s.cancel_search(), "主窗口本来就隐藏时，取消搜索不应还原");
}

#[test]
fn opening_main_clears_pending_restore() {
    // 主窗口可见 → 搜索窗藏起 → 用户点中记录（主动打开主窗口）
    let mut s = SpotlightSession::new();
    s.main_hidden_for_search(true);
    s.opening_main();
    assert!(!s.cancel_search(), "点中记录后不应再走“取消搜索还原”逻辑");

    // 已经隐藏过一次主窗口后，再次唤起搜索窗（主窗口此时不可见）时标记保持清空
    let mut s2 = SpotlightSession::new();
    s2.main_hidden_for_search(true);
    s2.main_hidden_for_search(false);
    assert!(s2.cancel_search(), "二次唤起搜索窗不应清掉已记录的“主窗口原本可见”");
}

#[test]
fn deferred_reveal_waits_for_frontend_before_showing() {
    let mut r = DeferredReveal::new();
    let token = r.request();
    assert!(r.should_fallback(token), "前端没有确认渲染完成时，该请求仍未结束");
    assert_eq!(r.on_timeout(token), RevealTimeout::Retry, "首次超时只重发通知，不能直接显示主窗口");
    r.present();
    assert!(!r.should_fallback(token), "前端确认后不应再兜底显示");
    assert_eq!(r.on_timeout(token), RevealTimeout::Done);
}

#[test]
fn deferred_reveal_ignores_stale_request_after_newer_request() {
    let mut r = DeferredReveal::new();
    let first = r.request();
    let second = r.request();
    assert!(!r.should_fallback(first), "有更新的请求时，旧请求的兜底应失效");
    assert!(r.should_fallback(second), "最新请求仍可兜底");
    r.present();
    assert!(!r.should_fallback(second));
}

#[test]
fn deferred_reveal_new_request_waits_for_its_own_present() {
    let mut r = DeferredReveal::new();
    let _ = r.request();
    r.present();
    let next = r.request();
    assert!(r.should_fallback(next), "前一次已确认不能当作新请求的确认");
}

#[test]
fn deferred_reveal_retries_notification_before_forcing_window() {
    let mut r = DeferredReveal::new();
    let token = r.request();

    // 前 3 次超时只重发通知，绝不直接显示主窗口
    for i in 0..3 {
        assert_eq!(r.on_timeout(token), RevealTimeout::Retry, "未回执时只应重发通知");
        assert!(r.should_fallback(token), "仍未收到回执");
        if i < 2 {
            assert!(!r.should_force_show(token), "重发未到上限不能强行显示窗口");
        }
    }
    assert!(r.should_force_show(token), "3 次重发机会已用尽");
    assert_eq!(r.on_timeout(token), RevealTimeout::ForceShow, "重发 3 次仍无回执才最后兜底显示");
}

#[test]
fn deferred_reveal_stops_retrying_after_frontend_presents() {
    let mut r = DeferredReveal::new();
    let token = r.request();
    assert_eq!(r.on_timeout(token), RevealTimeout::Retry);
    r.present();

    assert!(!r.should_fallback(token), "前端确认后该请求应结束");
    assert_eq!(r.on_timeout(token), RevealTimeout::Done, "已确认后不再重发");
    assert!(!r.should_force_show(token), "已确认后绝不强行显示");
}

#[test]
fn deferred_reveal_new_request_invalidates_old_token_and_resets_retries() {
    let mut r = DeferredReveal::new();
    let old = r.request();
    assert_eq!(r.on_timeout(old), RevealTimeout::Retry);
    let new = r.request();
    assert_ne!(old, new);

    assert_eq!(r.on_timeout(old), RevealTimeout::Done, "更新的请求应作废旧令牌");
    assert!(!r.should_fallback(old));
    for _ in 0..3 {
        assert_eq!(r.on_timeout(new), RevealTimeout::Retry, "新请求应重新获得 3 次重发机会");
    }
    assert_eq!(r.on_timeout(new), RevealTimeout::ForceShow);
}

#[test]
fn home_session_starts_closed_and_only_opens_when_requested() {
    // 启动后主页面是关闭的（驻留托盘）：搜索打开内容页不应把主页面打开
    let mut h = HomeSession::new();
    assert!(!h.is_open(), "程序启动时主页面不应处于打开状态");
    let req = OpenRequest { id: 7, return_home: h.is_open(), query: None };
    assert!(!req.return_home, "主页面未打开时，点中记录返回托盘而非回主页面");
    assert!(req.query.is_none());

    // 只有显式打开主页面（双击托盘图标）后，后续内容页关闭才回主页面
    h.open_home();
    assert!(h.is_open());
    let req2 = OpenRequest { id: 7, return_home: h.is_open(), query: None };
    assert!(req2.return_home, "主页面已打开时，关闭内容页应回主页面");

    // 窗口右上角 X / 关闭内容页后主页面会话结束
    h.close_home();
    assert!(!h.is_open());
}

#[test]
fn tray_single_click_waits_and_double_click_cancels_it() {
    let mut g = TrayClickGate::new();
    let token = g.single_release(1_000).expect("首次左键抬起应安排单击");
    assert!(g.single_is_current(token), "等待期间没有被取消时应可触发");

    // 300ms 内发生双击：取消待触发的单击，并吞掉双击后的抬起事件
    g.double_click(1_150);
    assert!(!g.single_is_current(token), "双击必须取消尚未触发的单击");
    assert_eq!(g.single_release(1_200), None, "双击后的抬起不应再触发单击");
}

#[test]
fn tray_single_click_allowed_again_after_double_click_guard() {
    let mut g = TrayClickGate::new();
    g.double_click(2_000);
    assert_eq!(g.single_release(2_100), None, "双击保护期内忽略抬起");
    let token = g.single_release(2_450).expect("保护期过后新的单击应生效");
    assert!(g.single_is_current(token));
}

#[test]
fn reveal_gate_accepts_only_first_ack_or_timeout() {
    let mut g = RevealGate::new();
    let token = g.begin(GateKind::SafeHidden).expect("应开始一次等待");
    assert_eq!(g.begin(GateKind::SafeHidden), None, "等待期间不应重复发起");
    assert!(g.accept(GateKind::SafeHidden, token), "回执应消费令牌");
    assert!(!g.accept(GateKind::SafeHidden, token), "迟到的超时不能重复执行");
    assert!(!g.accept(GateKind::SafeHidden, token), "迟到的回执也不能重复执行");
}

#[test]
fn reveal_gate_kind_mismatch_does_not_consume_token() {
    let mut g = RevealGate::new();
    let token = g.begin(GateKind::HomeView).expect("应开始一次等待");
    assert!(!g.accept(GateKind::SafeHidden, token), "不同类型的回执不能互相消费");
    let next = g.begin(GateKind::HomeView);
    assert_eq!(next, None, "旧等待未结束前不能发起新的等待");
    assert!(g.accept(GateKind::HomeView, token), "超时应消费当前令牌");
    assert!(!g.accept(GateKind::HomeView, token), "超时后迟到的回执应被忽略");
}

#[test]
fn reveal_gate_cancel_allows_new_wait_and_invalidates_old_token() {
    let mut g = RevealGate::new();
    let old = g.begin(GateKind::SafeHidden).expect("首次等待应成功");
    assert!(g.cancel(GateKind::SafeHidden), "取消应成功");
    assert!(!g.accept(GateKind::SafeHidden, old), "已取消的旧令牌不能生效");
    let new = g.begin(GateKind::SafeHidden).expect("取消后应能重新发起");
    assert_ne!(old, new);
    assert!(g.accept(GateKind::SafeHidden, new));
    assert!(!g.accept(GateKind::SafeHidden, old));
}

#[test]
fn reveal_gate_rejects_stale_token_from_previous_wait() {
    let mut g = RevealGate::new();
    let old = g.begin(GateKind::SafeHidden).expect("首轮等待应成功");
    assert!(g.accept(GateKind::SafeHidden, old), "首轮回执或超时消费令牌");
    let new = g.begin(GateKind::SafeHidden).expect("应能发起新一轮等待");
    assert_ne!(old, new);
    assert!(!g.accept(GateKind::SafeHidden, old), "上一轮迟到的回执不能提前放行新一轮");
    assert!(g.accept(GateKind::SafeHidden, new), "新一轮令牌应生效");
}

#[test]
fn open_request_carries_optional_query_for_frontend_locate() {
    // 搜索窗点中记录时必须把搜索词一起带给主窗口，用于打开后定位到命中处
    let with_query = OpenRequest { id: 7, return_home: false, query: Some("命中词".into()) };
    let v = serde_json::to_value(&with_query).unwrap();
    assert_eq!(v["id"], 7);
    assert_eq!(v["returnHome"], false);
    assert_eq!(v["query"], "命中词", "query 应以 camelCase 字段随 open-snippet 传给前端");

    // 没有搜索词时不携带该字段，旧前端/旧逻辑不受影响
    let plain = OpenRequest { id: 8, return_home: true, query: None };
    let v2 = serde_json::to_value(&plain).unwrap();
    assert!(v2.get("query").is_none(), "query 为 None 时不应序列化该字段");
    assert_eq!(v2["returnHome"], true);

    // OpenRequest 不再 Copy，需要能克隆后重复通知（延迟显示重发同一条请求）
    let cloned = with_query.clone();
    assert_eq!(cloned, with_query);
}

#[test]
fn normalize_open_query_trims_and_drops_blank() {
    assert_eq!(normalize_open_query(Some("  命中词 ".into())), Some("命中词".into()));
    assert_eq!(normalize_open_query(Some("   ".into())), None);
    assert_eq!(normalize_open_query(Some(String::new())), None);
    assert_eq!(normalize_open_query(None), None);
}
