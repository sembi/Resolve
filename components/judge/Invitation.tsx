"use client";
import { useEffect, useState } from "react";
export function CopyInvitation({ token }: { token: string }) {
  const [url, setUrl] = useState("");
  return (
    <details>
      <summary>Invite the team member from another browser</summary>
      <p>This private link opens enrollment for the assigned email.</p>
      <button
        type="button"
        className="secondary"
        onClick={() => setUrl(location.origin + "/invitation#" + token)}
      >
        Show invitation link
      </button>
      {url && (
        <input
          aria-label="Private invitation URL"
          readOnly
          value={url}
          onFocus={(e) => e.target.select()}
        />
      )}
    </details>
  );
}
export function AcceptInvitation() {
  const [error, setError] = useState("");
  useEffect(() => {
    const token = location.hash.slice(1);
    fetch("/api/enroll/invitation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then(async (r) => {
        if (!r.ok)
          throw Error("This invitation has expired or has already been used.");
        location.replace("/join");
      })
      .catch((e) => setError(e.message));
  }, []);
  return (
    <main className="jmain">
      {error || "Opening your organization’s invitation…"}{" "}
      {error && <a href="/signin">Sign in</a>}
    </main>
  );
}
