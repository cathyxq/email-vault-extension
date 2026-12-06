const PAGE_SIZE = 100;
const TABLE = "/rest/v1/email_vault_captures";

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createVaultRemote(projectUrl, publishableKey, fetcher = fetch) {
  const base = new URL(projectUrl);
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(base.origin) || base.href !== base.origin + "/" ||
      !publishableKey?.startsWith("sb_publishable_")) {
    throw new Error("Email Vault sync needs a Supabase project URL and publishable key.");
  }

  async function request(path, { accessToken, method = "GET", body } = {}) {
    const headers = { apikey: publishableKey };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      if (path.startsWith(TABLE)) headers.Prefer = "return=representation";
    }
    const response = await fetcher(new URL(path, base), {
      method, headers, redirect: "error", credentials: "omit",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      const error = new Error(`Email Vault sync request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  function capturePath(id, fields, revision) {
    const params = new URLSearchParams({ capture_id: `eq.${id}`, select: fields });
    if (revision !== undefined) params.set("revision", `eq.${revision}`);
    return TABLE + "?" + params;
  }

  return {
    async signIn(identity) {
      const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      const redirect = new URL(identity.getRedirectURL("email-vault-auth"));
      const authorize = new URL("/auth/v1/authorize", base);
      authorize.search = new URLSearchParams({
        provider: "google",
        redirect_to: redirect.href,
        code_challenge: base64Url(new Uint8Array(hash)),
        code_challenge_method: "s256"
      });
      const result = await identity.launchWebAuthFlow({ url: authorize.href, interactive: true });
      if (!result) throw new Error("Google sign-in was not completed.");
      const callback = new URL(result);
      const code = callback.searchParams.get("code");
      if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname || !code) {
        throw new Error("Google sign-in did not return to Email Vault. Check the project's authorized redirect URL.");
      }
      return request("/auth/v1/token?grant_type=pkce", {
        method: "POST", body: { auth_code: code, code_verifier: verifier }
      });
    },

    refresh(refreshToken) {
      return request("/auth/v1/token?grant_type=refresh_token", {
        method: "POST", body: { refresh_token: refreshToken }
      });
    },

    signOut(accessToken) {
      return request("/auth/v1/logout?scope=local", { method: "POST", accessToken });
    },

    async listCaptures(accessToken) {
      const all = [];
      let after;
      while (true) {
        const params = new URLSearchParams({
          select: "capture_id,revision,is_deleted",
          order: "capture_id.asc",
          limit: String(PAGE_SIZE)
        });
        if (after) params.set("capture_id", `gt.${after}`);
        const page = await request(TABLE + "?" + params, { accessToken });
        all.push(...page);
        if (page.length < PAGE_SIZE) return all;
        const last = page.at(-1).capture_id;
        if (last === after) throw new Error("Email Vault sync could not advance to the next results page.");
        after = last;
      }
    },

    async readCapture(accessToken, id, revision) {
      const rows = await request(capturePath(id, "capture_id,revision,is_deleted,payload", revision), { accessToken });
      return rows[0] || null;
    },

    async writeCapture(accessToken, id, payload, expectedRevision) {
      const body = { payload, is_deleted: payload === null };
      const summary = "capture_id,revision,is_deleted";
      if (expectedRevision != null) {
        const rows = await request(capturePath(id, summary, expectedRevision), { accessToken, method: "PATCH", body });
        return rows[0] || null;
      }
      try {
        const rows = await request(TABLE + "?select=" + summary, {
          accessToken, method: "POST", body: { capture_id: id, ...body }
        });
        return rows[0] || null;
      } catch (error) {
        if (error.status === 409) return null;
        throw error;
      }
    }
  };
}
