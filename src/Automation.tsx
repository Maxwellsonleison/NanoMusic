import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as bridge from "./lib/automation/bridge";
import "./automation.css";

const labels: Record<string, string> = {
  "playback.read": "播放状态",
  "playback.control": "控制播放",
  "library.read": "浏览曲库",
  "favorites.write": "编辑收藏",
  "queue.read": "查看队列",
  "queue.write": "修改队列",
  "playlists.read": "查看歌单",
  "playlists.write": "编辑歌单",
  "playlists.delete": "申请删除歌单",
  "appearance.read": "查看外观",
  "appearance.write": "切换特效和皮肤",
};
const useBridge = () => useSyncExternalStore(bridge.subscribe, bridge.snapshot);
export function AutomationSettings({ language }: { language: string }) {
  const { generation, scopes, pairing, peers, log } = useBridge();
  const english = language === "en";
  const tr = (cn: string, en: string) => (english ? en : cn);
  const [draft, setDraft] = useState<Record<string, string[]>>({});
  const [config, setConfig] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const remaining = Math.max(0, Math.ceil((pairing - now) / 1000));
  useEffect(() => {
    if (!generation) return;
    void bridge
      .config()
      .then(setConfig)
      .catch(() => setConfig(""));
  }, [generation]);
  useEffect(() => {
    if (!pairing || !remaining) return;
    const timer = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [remaining, pairing]);
  function act(task: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    void task()
      .catch((e) =>
        setError(
          String(e).includes("ENDPOINT_BUSY")
            ? tr(
                "本地通道不可用，请检查其他 NanoMusic 实例。",
                "Local endpoint unavailable. Check other NanoMusic instances.",
              )
            : tr("操作未完成，请检查连接后重试。", "Could not complete. Check the connection and retry."),
        ),
      )
      .finally(() => setBusy(false));
  }
  return (
    <section className="nm-mcp">
      <div className="nm-mcp-row">
        <strong>{tr("AI 助手 · 本机 MCP", "AI assistants · Local MCP")}</strong>
        <button
          className="secondary-button"
          disabled={busy}
          onClick={() => act(generation ? bridge.disable : bridge.enable)}
        >
          {generation ? tr("关闭并断开全部", "Turn off and disconnect") : tr("开启 MCP", "Enable MCP")}
        </button>
      </div>
      <p>
        {tr(
          "仅本次运行有效。助手可能将获准读取的歌曲和歌单信息发送到云端。",
          "Session only. Assistants may send authorized metadata to cloud services.",
        )}
      </p>
      {error && <p role="alert">{error}</p>}
      {generation && (
        <>
          <details>
            <summary>{tr("助手配置 · 标准输入输出", "Assistant configuration · stdio")}</summary>
            <textarea readOnly rows={10} value={config} onFocus={(e) => e.target.select()} aria-label="MCP JSON" />
            <button className="secondary-button" onClick={() => act(() => navigator.clipboard.writeText(config))}>
              {tr("复制配置", "Copy configuration")}
            </button>
          </details>
          <p>
            {tr(
              "先允许配对，再连接助手或调用 get_connection_status。仅授权你刚启动的进程，PID 不能证明助手身份。",
              "Allow pairing, then connect or call get_connection_status. Approve only the process you started. PID does not identify the assistant.",
            )}
          </p>
          <button
            className="secondary-button"
            disabled={busy || peers.length >= 4}
            onClick={() =>
              act(() => {
                setNow(Date.now());
                return bridge.pair(!remaining);
              })
            }
          >
            {remaining
              ? tr("取消配对", "Cancel pairing") + " · " + remaining + "s"
              : tr("允许配对 60 秒", "Allow pairing for 60s")}
          </button>
          {peers.map((peer) => {
            const { client, pid, scopes: allowed } = peer;
            const selected = draft[client] ?? allowed;
            return (
              <fieldset key={client} disabled={busy}>
                <legend>
                  PID {pid} · {allowed.length ? tr("已授权", "Connected") : tr("待授权", "Pending")}
                </legend>
                <div className="nm-mcp-scopes">
                  {(allowed.length ? allowed : scopes).map((scope) => (
                    <label key={scope} title={scope}>
                      <input
                        type="checkbox"
                        value={scope}
                        checked={selected.includes(scope)}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            [client]: e.target.checked ? [...selected, scope] : selected.filter((s) => s !== scope),
                          })
                        }
                      />
                      {english ? scope : labels[scope]}
                    </label>
                  ))}
                </div>
                <div className="nm-mcp-row">
                  <button className="secondary-button" onClick={() => act(() => bridge.permissions(peer, []))}>
                    {tr("断开", "Disconnect")}
                  </button>
                  <button
                    className="primary-button"
                    disabled={!selected.length || selected.length === allowed.length}
                    onClick={() => act(() => bridge.permissions(peer, selected))}
                  >
                    {allowed.length ? tr("缩小权限", "Reduce access") : tr("授权连接", "Authorize")}
                  </button>
                </div>
              </fieldset>
            );
          })}
        </>
      )}
      {!!log.length && (
        <details>
          <summary>
            {tr("本次活动记录", "Session activity")} · {log.length}
          </summary>
          <pre>{log.join("\n")}</pre>
          <button className="secondary-button" onClick={bridge.clearLog}>
            {tr("清空记录", "Clear")}
          </button>
        </details>
      )}
    </section>
  );
}
export function AutomationReview({ language }: { language: string }) {
  const { review } = useBridge();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!review) return;
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, [review]);
  if (!review) return null;
  return (
    <dialog
      className="nm-mcp-review"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        review.answer();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <strong>MCP · PID {review.peer.pid}</strong>
      <p>{review.message}</p>
      <p>
        {language === "en" ? "Confirm by " : "确认截止时间 "}
        {new Date(review.expires).toLocaleTimeString()}
      </p>
      <div className="nm-mcp-row">
        <button className="secondary-button" autoFocus onClick={() => review.answer()}>
          {language === "en" ? "Decline" : "拒绝"}
        </button>
        <button className="primary-button" onClick={() => review.answer(true)}>
          {language === "en" ? "Confirm" : "确认操作"}
        </button>
      </div>
    </dialog>
  );
}
