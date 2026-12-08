(() => {
  const text = document.getElementById("text"),
    status = document.getElementById("status"),
    grid = document.getElementById("listener-channel"),
    notice = document.getElementById("channel-notice"),
    channelStatus = document.getElementById("listener-status"),
    audioIndicator = document.getElementById("audio-indicator"),
    textIndicator = document.getElementById("text-indicator"),
    svgNamespace = "http://www.w3.org/2000/svg";
  let connection,
    retry,
    connectTimeout,
    watchdog,
    lastResponse,
    closed = false,
    channels = [],
    selected = null,
    initialized = false,
    textPending = false,
    playback = { channelId: null, active: false, phase: "idle" };
  const audioLabels = {
    idle: ["pause", "Audio paused"],
    paused: ["pause", "Audio paused"],
    waiting: ["waiting", "Audio waiting"],
    connecting: ["loading", "Loading audio…"],
    playing: ["playing", "Audio playing"],
    error: ["error", "Audio unavailable"],
  };
  function setIndicator(element, icon, label) {
    element.dataset.icon = icon;
    element.querySelector("use").setAttribute("href", "#listener-" + icon);
    const caption = element.querySelector("span");
    if (caption.textContent !== label) caption.textContent = label;
  }
  function updateTextIndicator() {
    if (!selected) return;
    if (connection?.readyState !== WebSocket.OPEN) {
      setIndicator(textIndicator, "loading", "Reconnecting text…");
    } else if (textPending) {
      setIndicator(textIndicator, "loading", "Loading text…");
    } else if (playback.state === "error") {
      setIndicator(textIndicator, "error", "Text unavailable");
    } else if (!text.hidden) {
      setIndicator(textIndicator, "ready", "Text available");
    } else if (playback.state === "live") {
      setIndicator(textIndicator, "loading", "Waiting for text…");
    } else {
      setIndicator(textIndicator, "waiting", "Text awaiting broadcast");
    }
  }
  function syncPlayback() {
    for (const tile of grid.children) {
      const channel = channels.find(
        (item) => item.id === tile.dataset.channelId,
      );
      if (!channel) continue;
      const current = playback.channelId === channel.id;
      const canPause = current && playback.wanted;
      tile.dataset.playback = current ? playback.phase : "idle";
      tile.querySelector("use").setAttribute(
        "href", canPause ? "#listener-pause" : "#listener-play",
      );
      tile.setAttribute("aria-pressed", String(channel.id === selected));
      const label =
        (canPause ? "Pausar " : "Ouvir ") +
        channel.nativeName;
      tile.setAttribute("aria-label", label);
      tile.title = label;
    }
    channelStatus.hidden = !selected;
    if (selected) {
      const { phase, channelId, state } = playback;
      const audioPhase = channelId !== selected ? "idle" :
        phase === "waiting" && state === "error" ? "error" : phase;
      setIndicator(audioIndicator, ...audioLabels[audioPhase]);
      updateTextIndicator();
    }
  }
  window.translationPlayer.subscribe((value) => {
    playback = value;
    syncPlayback();
  });
  function showText() {
    text.hidden = !text.textContent.trim();
    updateTextIndicator();
  }
  function choose(id, notify = true) {
    const channel = channels.find((item) => item.id === id),
      next = channel?.id ?? null,
      changed = next !== selected;
    selected = next;
    grid.dataset.selectedChannel = selected || "";
    if (changed) {
      textPending = Boolean(selected);
      text.replaceChildren();
      showText();
    }
    if (notify && channel)
      window.translationPlayer.activateChannel(
        selected,
        channel.nativeName,
        channel.state,
      );
    else
      window.translationPlayer.selectChannel(
        selected,
        channel?.nativeName,
        channel?.state,
      );
    renderCards();
    if (
      notify &&
      changed &&
      selected &&
      connection?.readyState === WebSocket.OPEN
    )
      connection.send(
        JSON.stringify({ action: "select-channel", channelId: selected }),
      );
  }
  function renderCards() {
    const focused = document.activeElement?.dataset.channelId;
    grid.dataset.count = channels.length;
    grid.dataset.selectedChannel = selected || "";
    grid.replaceChildren();
    for (const channel of channels) {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "listener-channel-tile";
      tile.dataset.channelId = channel.id;
      const flag = window.TranslationFlags[channel.id];
      if (flag) {
        const img = document.createElement("img");
        img.src = "/flags/" + flag + ".svg";
        img.alt = "";
        img.setAttribute("aria-hidden", "true");
        img.className = "language-flag";
        tile.append(img);
      } else {
        const icon = document.createElement("span");
        icon.textContent = "🌐";
        icon.setAttribute("aria-hidden", "true");
        tile.append(icon);
      }
      const actionIcon = document.createElementNS(svgNamespace, "svg");
      actionIcon.setAttribute("class", "listener-channel-action");
      actionIcon.setAttribute("aria-hidden", "true");
      actionIcon.append(document.createElementNS(svgNamespace, "use"));
      tile.append(actionIcon);
      tile.onclick = () => {
        notice.textContent = "";
        choose(channel.id);
      };
      grid.append(tile);
    }
    syncPlayback();
    if (focused)
      [...grid.children]
        .find((tile) => tile.dataset.channelId === focused)
        ?.focus({ preventScroll: true });
  }
  function catalogue(list) {
    document.getElementById("broadcast-notice").hidden = list.some(
      (channel) => channel.state === "live",
    );
    channels = list;
    if (selected && !list.some((channel) => channel.id === selected)) {
      choose(null, false);
      notice.textContent =
        "O canal que você ouvia foi fechado. Escolha outro canal aberto.";
    } else {
      const current = channels.find((channel) => channel.id === selected);
      if (current) window.translationPlayer.updateState(current.state);
      renderCards();
    }
  }
  function connect() {
    clearTimeout(retry);
    const room = location.pathname.split("/").pop();
    connection = new WebSocket(
      `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/audience-ws/${room}`,
    );
    connectTimeout = setTimeout(() => {
      document.getElementById("reconnect-portal").hidden = false;
      connection.close();
    }, 8000);
    connection.onopen = () => {
      clearTimeout(connectTimeout);
      lastResponse = Date.now();
      watchdog = setInterval(() => {
        if (Date.now() - lastResponse > 45000) {
          document.getElementById("reconnect-portal").hidden = false;
          connection.close();
        }
      }, 15000);
      document.getElementById("reconnect-portal").hidden = true;
      updateTextIndicator();
    };
    connection.onmessage = (event) => {
      lastResponse = Date.now();
      if (typeof event.data !== "string") return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.channels) catalogue(message.channels);
      if (!initialized && message.channels) {
        initialized = true;
        renderCards();
      }
      if (message.selectionError) {
        notice.textContent = message.selectionError;
        return;
      }
      if (message.channelClosed) {
        choose(null, false);
        notice.textContent =
          "O canal que você ouvia foi fechado. Escolha outro canal aberto.";
      }
      if (
        Object.hasOwn(message, "selectedChannel") &&
        message.selectedChannel !== selected
      ) {
        if (selected && channels.some((channel) => channel.id === selected)) {
          connection.send(
            JSON.stringify({ action: "select-channel", channelId: selected }),
          );
          return;
        }
      }
      if (message.channelId !== selected || !selected) return;
      if (message.state) {
        status.textContent = message.state;
        window.translationPlayer.updateState(message.state);
      }
      if (message.reset) text.replaceChildren();
      if (typeof message.snapshot === "string") {
        textPending = false;
        text.textContent = message.snapshot;
      }
      const content = message.content;
      if (content) {
        const follow =
          text.scrollHeight - text.scrollTop - text.clientHeight < 60;
        if (content.outputTranscription?.text) {
          textPending = false;
          text.append(
            document.createTextNode(content.outputTranscription.text),
          );
        }
        if (content.turnComplete) text.append(document.createTextNode("\n\n"));
        if (text.textContent.length > 50000)
          text.textContent = text.textContent.slice(-50000);
        if (follow) text.scrollTop = text.scrollHeight;
      }
      showText();
    };
    connection.onclose = () => {
      clearInterval(watchdog);
      clearTimeout(connectTimeout);
      document.getElementById("reconnect-portal").hidden = false;
      status.textContent = "Texto desconectado. Reconectando…";
      textPending = Boolean(selected);
      updateTextIndicator();
      if (!closed) retry = setTimeout(connect, 2500);
    };
    connection.onerror = () => connection.close();
  }
  window.addEventListener("pagehide", () => {
    closed = true;
    clearTimeout(connectTimeout);
    clearTimeout(retry);
    connection?.close();
  });
  window.addEventListener("pageshow", () => {
    if (closed) {
      closed = false;
      connect();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (
      !document.hidden &&
      !closed &&
      connection?.readyState === WebSocket.CLOSED
    )
      connect();
  });
  connect();
})();
