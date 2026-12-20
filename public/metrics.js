// The shared beacon sends JSON with credentials by default. The collector
// supports anonymous CORS only. Keep all other beacon traffic untouched.
{
  const send = navigator.sendBeacon?.bind(navigator);
  let click;
  document.addEventListener(
    "click",
    (event) => {
      click = event;
      setTimeout(() => {
        if (click === event) click = undefined;
      }, 0);
    },
    true,
  );
  navigator.sendBeacon = (url, body) => {
    if (
      url === "https://ops.pistacks.com/v1/beacon" &&
      location.hostname !== "cleardora.pistacks.com"
    )
      return true;
    if (url !== "https://ops.pistacks.com/v1/beacon")
      return send?.(url, body) ?? false;
    // Snapshot the click before reading the shared beacon asynchronously.
    // A standalone beacon (including when app.js fails to load) still counts.
    if (body instanceof Blob && body.type === "application/json") {
      const duplicate = click?.eventPhase && click.clearDoraUpgradeSent;
      body
        .text()
        .then((text) => {
          if (duplicate && JSON.parse(text).stage === "upgrade_click") return;
          post(text);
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
