(function () {
  "use strict";
  const originalFetch = window.fetch.bind(window);
  let csrfTokenPromise = null;

  async function getCsrfToken() {
    if (!csrfTokenPromise) {
      csrfTokenPromise = originalFetch("/api/auth/csrf", {
        method: "GET",
        credentials: "include",
        headers: { "Accept": "application/json" },
        cache: "no-store"
      }).then(async response => {
        if (!response.ok) throw new Error("Security token could not be loaded.");
        const data = await response.json();
        if (!data.csrfToken) throw new Error("Security token was not returned.");
        return data.csrfToken;
      }).catch(error => {
        csrfTokenPromise = null;
        throw error;
      });
    }
    return csrfTokenPromise;
  }

  window.fetch = async function (input, init) {
    const options = init ? { ...init } : {};
    const method = String(options.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, window.location.href);
    const isApi = url.origin === window.location.origin && url.pathname.startsWith("/api/");
    if (isApi && !["GET", "HEAD", "OPTIONS"].includes(method)) {
      const token = await getCsrfToken();
      const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined));
      headers.set("x-csrf-token", token);
      options.headers = headers;
      if (!options.credentials) options.credentials = "include";
    }
    return originalFetch(input, options);
  };
})();
