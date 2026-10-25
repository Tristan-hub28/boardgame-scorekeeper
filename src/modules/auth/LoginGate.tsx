import { useState } from "react";

export function LoginGate({ state, message, busy, onLogin, onRetry }: {
  state: "checking" | "login" | "error";
  message: string;
  busy: boolean;
  onLogin: (password: string) => Promise<void>;
  onRetry: () => Promise<void>;
}) {
  const [password, setPassword] = useState("");
  return (
    <main className="login-screen">
      <div className="login-card">
        <div className="brand-symbol">♧</div>
        <h1>同桌</h1>
        <p>好朋友，同一桌。输入内测访问密码，继续记录每一局。</p>
        {state === "checking" ? <p role="status">正在连接云端…</p> :
          state === "error" ? (
            <>
              <p className="error" role="alert">{message || "云端暂时不可用，请检查网络后重试。"}</p>
              <button className="primary" onClick={() => void onRetry()}>重试连接</button>
            </>
          ) : (
            <form onSubmit={(event) => {
              event.preventDefault();
              void onLogin(password).finally(() => setPassword(""));
            }}>
              <label htmlFor="access-password">内测访问密码</label>
              <input id="access-password" type="password" autoComplete="current-password"
                required value={password} onChange={(event) => setPassword(event.target.value)} />
              {message && <p className="error" role="alert">{message}</p>}
              <button className="primary" type="submit" disabled={busy || !password}>进入计分器</button>
            </form>
          )}
      </div>
    </main>
  );
}
