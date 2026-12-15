// The shared beacon sends JSON with credentials by default. The collector
// supports anonymous CORS only. Keep all other beacon traffic untouched.
if (navigator.sendBeacon) {
  const send = navigator.sendBeacon.bind(navigator);
  navigator.sendBeacon = (url, body) => {
    if (
      url === "https://ops.pistacks.com/v1/beacon" &&
      location.hostname !== "dora.pistacks.com"
    )
      return true;
    if (url !== "https://ops.pistacks.com/v1/beacon") return send(url, body);
    // beacon.js also reports pricing/Polar clicks with the raw checkout URL.
    // app.js sends a single string beacon with the CTA name instead.
    if (body instanceof Blob && body.type === "application/json") {
      body
        .text()
        .then((text) => {
          if (JSON.parse(text).stage !== "upgrade_click") post(text);
        })
        .catch(() => {});
    } else post(body);
    return true;
    function post(body) {
      fetch(url, {
        method: "POST",
        body,
        credentials: "omit",
        keepalive: true,
        mode: "no-cors",
      }).catch(() => {});
    }
  };
}
