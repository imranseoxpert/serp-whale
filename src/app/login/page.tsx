"use client";
import { useState } from "react";
import { Button, Field, ErrorBox } from "@/components/ui";
export default function Login() {
  const [pw, setPw] = useState(""); const [token, setToken] = useState(""); const [err, setErr] = useState<string | null>(null);
  const go = async () => { setErr(null); const r = await fetch("/api/auth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: pw || undefined, token: token || undefined }) }); if (r.ok) window.location.href = new URLSearchParams(location.search).get("next") || "/"; else setErr((await r.json()).error); };
  return <div className="fixed inset-0 bg-bg flex items-center justify-center"><div className="card w-96"><h1 className="font-semibold text-lg mb-3">Sign in to SERP Whale</h1><Field label="App password"><input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} /></Field><div className="text-center text-xs text-muted my-2">or</div><Field label="Team member token"><input className="input" value={token} onChange={(e) => setToken(e.target.value)} /></Field><ErrorBox error={err} /><Button variant="primary" className="mt-3 w-full justify-center" onClick={go}>Sign in</Button></div></div>;
}
