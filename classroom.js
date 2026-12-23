// In-app live classroom: one teacher and one student. Video goes browser to browser (WebRTC);
// Firestore only introduces them to each other and carries the chat and lesson board.
(() => {
  // Add your TURN server here so classes also work on strict school or mobile networks.
  const RTC = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
  let room = null;

  const make = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const newId = () => Math.random().toString(36).slice(2, 10);

  const style = make('style');
  style.textContent = `
    #classroom{position:fixed;inset:0;z-index:5;overflow:auto;background:var(--bg);color:var(--ink);padding:14px}
    #classroom .videos{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px;margin-bottom:10px}
    #classroom figure{margin:0}
    #classroom video{width:100%;aspect-ratio:4/3;max-height:52vh;background:#10151f;border-radius:12px}
    #classroom textarea{width:100%}
    #classroom .text{white-space:pre-wrap;min-height:60px;font-size:18px}
    #classroom .log{max-height:220px;overflow-y:auto;margin-bottom:8px}
    #classroom form{display:flex;gap:8px}#classroom form input{flex:1;min-width:0}
    #classroom .stage{display:none}
    #classroom .call.sharing{display:grid;grid-template-columns:180px minmax(0,1fr);gap:10px;align-items:start;margin-bottom:10px}
    #classroom .sharing .videos{display:flex;flex-direction:column;margin:0}
    #classroom .sharing figure{font-size:13px}
    #classroom .sharing .stage{display:block;min-width:0}
    #classroom .screen{position:relative;margin:0 auto;background:#10151f}
    #classroom .screen video{display:block;width:100%;height:100%;max-height:none;border-radius:0;object-fit:contain}
    #classroom .screen canvas{position:absolute;inset:0;width:100%;height:100%}
    #classroom .screen canvas.drawing{cursor:crosshair;touch-action:none}
    #classroom .tools{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}
    #classroom .swatch{width:36px;height:36px;padding:0;border-radius:50%}
    #classroom .tools .on{outline:3px solid var(--ink);outline-offset:1px}
    @media(max-width:700px){#classroom .call.sharing{grid-template-columns:minmax(0,1fr)}
      #classroom .sharing .videos{flex-direction:row}#classroom .sharing figure{width:50%}}`;
  document.head.append(style);

  window.openClassroom = async ({ room: key, name, other, role }) => {
    if (room) return;
    const r = (room = { id: newId(), role, name, stops: [], pc: null, queue: Promise.resolve() });
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        room = null;
        return alert('Please allow microphone access, then try again.');
      }
    }
    r.stream = stream;

    const mine = make('video', { autoplay: true, muted: true, playsInline: true, srcObject: stream });
    r.theirs = make('video', { autoplay: true, playsInline: true });
    const status = make('p', { role: 'status', textContent: `Waiting for ${other}…` });
    r.say = (text) => { status.textContent = text; };
    const button = (label, onclick) => make('button', { type: 'button', textContent: label, onclick });

    const toggle = (kind, off, on) => (e) => {
      const track = stream.getTracks().find((t) => t.kind === kind);
      if (!track) return;
      track.enabled = !track.enabled;
      e.target.textContent = track.enabled ? off : on;
    };
    r.cameraTrack = () => r.stream.getVideoTracks()[0] || null;
    r.screenTrack = () => r.screen?.getVideoTracks()[0] || null;
    const sendScreen = () => r.pc?.getTransceivers()[2]?.sender.replaceTrack(r.screenTrack());

    r.screenVideo = make('video', { autoplay: true, muted: true, playsInline: true });
    const canvas = make('canvas', { className: 'drawing', ariaLabel: 'Annotations on the shared screen' });
    const frame = make('div', { className: 'screen' }, r.screenVideo, canvas);
    const tools = make('div', { className: 'tools' });
    const stage = make('div', { className: 'stage' }, tools, frame);
    const fit = () => {
      const { videoWidth: w, videoHeight: h } = r.screenVideo;
      const ratio = w && h ? w / h : 16 / 9;
      frame.style.aspectRatio = ratio;
      frame.style.width = `min(100%, ${75 * ratio}vh)`; // the frame matches the picture, so drawings line up
      paint();
    };
    r.screenVideo.onresize = r.screenVideo.onloadedmetadata = fit;

    // Who is sharing: { by: 'teacher' | 'student' } or nothing.
    let shared = null;
    r.layout = () => {
      const theirs = !r.screen && shared && shared.by !== role && r.remoteScreen;
      const on = !!(r.screen || theirs);
      r.call.classList.toggle('sharing', on);
      const source = r.screen || (theirs ? r.remoteScreen : null);
      if (r.screenVideo.srcObject !== source) r.screenVideo.srcObject = source;
      share.disabled = !!theirs;
      if (on) fit();
    };

    // ---- annotations: points are stored as 0..1 of the picture, so every screen size matches ----
    const strokes = new Map();
    let colour = role === 'teacher' ? '#e11d48' : '#2563eb', highlight = false, current = null, sentAt = 0;
    function paint() {
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width) return;
      canvas.width = width * devicePixelRatio;
      canvas.height = height * devicePixelRatio;
      const g = canvas.getContext('2d');
      g.scale(devicePixelRatio, devicePixelRatio);
      g.lineCap = g.lineJoin = 'round';
      [...strokes.values()].sort((a, b) => a.at - b.at).forEach((s) => {
        g.globalAlpha = s.highlight ? 0.35 : 1;
        g.strokeStyle = s.colour;
        g.lineWidth = width * (s.highlight ? 0.022 : 0.004);
        g.beginPath();
        g.moveTo(s.points[0] * width, s.points[1] * height);
        for (let i = 0; i < s.points.length; i += 2) g.lineTo(s.points[i] * width, s.points[i + 1] * height);
        g.stroke();
      });
    }
    const resized = new ResizeObserver(() => paint());
    resized.observe(canvas);
    r.stops.push(() => resized.disconnect());

    const saveStroke = (s) => r.path && fs.doc(`${r.path}/ink/${s.id}`).set({ ...s, points: [...s.points] }).catch(failed);
    const removeStroke = (id) => {
      strokes.delete(id);
      paint();
      if (r.path) fs.doc(`${r.path}/ink/${id}`).delete().catch(failed);
    };
    const clearInk = () => [...strokes.keys()].forEach(removeStroke);
    const point = (e) => {
      const box = canvas.getBoundingClientRect();
      return [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height]
        .map((n) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000);
    };
    canvas.onpointerdown = (e) => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      current = { id: newId(), by: role, at: Date.now(), colour, highlight, points: point(e) };
      current.points.push(...current.points); // a tap leaves a dot
      strokes.set(current.id, current);
      paint();
    };
    canvas.onpointermove = (e) => {
      if (!current) return;
      if (current.points.length < 3000) current.points.push(...point(e));
      paint();
      if (Date.now() - sentAt > 300) { sentAt = Date.now(); saveStroke(current); } // the other person sees it as you draw
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      if (!current) return;
      saveStroke(current);
      current = null;
    };

    const colours = [['Red', '#e11d48'], ['Blue', '#2563eb'], ['Green', '#16a34a'], ['Yellow', '#facc15'], ['Black', '#111827']];
    const pen = button('Pen', () => pick(colour, false));
    const marker = button('Highlighter', () => pick(colour, true));
    const swatches = colours.map(([label, value]) => {
      const b = button('', () => pick(value, highlight));
      b.className = 'swatch';
      b.style.background = value;
      b.title = label;
      b.setAttribute('aria-label', label);
      return b;
    });
    function pick(value, wide) {
      colour = value;
      highlight = wide;
      pen.classList.toggle('on', !wide);
      marker.classList.toggle('on', wide);
      swatches.forEach((b, i) => b.classList.toggle('on', colours[i][1] === value));
    }
    pick(colour, false);
    tools.append(pen, marker, ...swatches,
      button('Undo', () => { const last = [...strokes.values()].filter((s) => s.by === role).sort((a, b) => a.at - b.at).pop(); if (last) removeStroke(last.id); }),
      button('Clear all', clearInk));

    const shareDoc = () => fs.doc(`${r.path}/live/share`);
    const stopShare = () => {
      if (!r.screen) return;
      r.screen.getTracks().forEach((t) => t.stop());
      r.screen = null;
      share.textContent = 'Share screen';
      sendScreen();
      clearInk();
      if (r.path) shareDoc().delete().catch(failed);
      r.layout();
    };
    const share = button('Share screen', async () => {
      if (r.screen) return stopShare();
      try {
        // Keep TeachFlow in front after picking a tab or window (Chrome and Edge).
        const controller = window.CaptureController && new CaptureController();
        const screen = await navigator.mediaDevices.getDisplayMedia(controller ? { video: true, controller } : { video: true });
        try { controller?.setFocusBehavior('no-focus-change'); } catch { /* a whole screen was picked: nothing to keep in front */ }
        if (room !== r) return screen.getTracks().forEach((t) => t.stop());
        clearInk();
        r.screen = screen;
        screen.getVideoTracks()[0].onended = stopShare;
        share.textContent = 'Stop sharing';
        sendScreen();
        if (r.path) shareDoc().set({ by: role }).catch(failed);
        r.layout();
      } catch {
        r.say('Screen sharing was not started.');
      }
    });
    share.hidden = !navigator.mediaDevices.getDisplayMedia;

    const board = role === 'teacher'
      ? make('textarea', { rows: 5, ariaLabel: 'Lesson board' })
      : make('div', { className: 'text' });
    const log = make('div', { className: 'log' });
    const text = make('input', { ariaLabel: 'Chat message', placeholder: 'Type a message', maxLength: 500 });
    const chat = make('form', {}, text, make('button', { className: 'go', textContent: 'Send' }));

    r.view = make('div', { id: 'classroom' },
      make('div', { className: 'bar' },
        make('h1', { textContent: `Class with ${other}` }),
        button('Mute mic', toggle('audio', 'Mute mic', 'Unmute mic')),
        button('Turn camera off', toggle('video', 'Turn camera off', 'Turn camera on')),
        share,
        button('Leave class', leave)),
      status,
      (r.call = make('div', { className: 'call' },
        make('div', { className: 'videos' },
          make('figure', {}, r.theirs, make('figcaption', { textContent: other })),
          make('figure', {}, mine, make('figcaption', { textContent: `${name} (you)` }))),
        stage)),
      make('div', { className: 'card' }, make('h3', { textContent: 'Lesson board' }), board),
      make('div', { className: 'card' }, make('h3', { textContent: 'Chat' }), log, chat));
    document.body.append(r.view);
    r.layout();

    const addChat = (m) => {
      log.append(make('div', {}, make('b', { textContent: `${m.from}: ` }), m.text));
      log.scrollTop = log.scrollHeight;
    };
    chat.onsubmit = (e) => {
      e.preventDefault();
      const message = text.value.trim();
      if (!message) return;
      text.value = '';
      if (!r.path) return addChat({ from: name, text: message });
      fs.collection(`${r.path}/chat`).add({ from: name, text: message, at: Date.now() }).catch(failed);
    };

    // The teacher demo has no account, so it shows the classroom without connecting anyone.
    if (me === 'demo') return r.say('Demo only: nobody else can join this room.');

    r.path = `rooms/${key}`;
    const failed = () => r.say('Could not connect. Check the Firestore rules and your internet.');
    const listen = (ref, fn) => r.stops.push(ref.onSnapshot(fn, failed));
    const doc = (who) => fs.doc(`${r.path}/live/${who}`);
    r.mineRef = doc(role);

    let typing;
    if (role === 'teacher') {
      board.oninput = () => {
        clearTimeout(typing);
        typing = setTimeout(() => doc('board').set({ text: board.value }).catch(failed), 400);
      };
    }
    listen(doc('board'), (s) => {
      const value = s.data()?.text || '';
      if (role !== 'teacher') board.textContent = value;
      else if (document.activeElement !== board) board.value = value;
    });
    let seen = 0;
    listen(fs.collection(`${r.path}/chat`).orderBy('at').limitToLast(50), (s) => {
      s.docs.map((d) => d.data()).filter((m) => m.at > seen).forEach((m) => { seen = m.at; addChat(m); });
    });

    listen(shareDoc(), (s) => {
      const value = s.data() || null;
      if (value?.by === role && !r.screen) return void shareDoc().delete().catch(failed); // left over from a closed tab
      shared = value;
      r.layout();
    });
    listen(fs.collection(`${r.path}/ink`).orderBy('at'), (s) => {
      strokes.clear();
      s.docs.map((d) => d.data()).forEach((stroke) => strokes.set(stroke.id, stroke));
      if (current) strokes.set(current.id, current);
      paint();
    });

    try {
      await r.mineRef.set({ id: r.id });
    } catch {
      return failed();
    }
    if (room !== r) return;
    // Handle one signalling message at a time.
    const next = (job) => { r.queue = r.queue.then(() => (room === r ? job() : null)).catch((e) => { console.error(e); failed(); }); };

    if (role === 'teacher') {
      let calling = null, callId = null;
      listen(doc('student'), (s) => next(async () => {
        const student = s.data();
        if (!student) { calling = null; return hangUp(r, `Waiting for ${other}…`); }
        if (student.id !== calling) { // a new arrival: call them
          calling = student.id;
          callId = newId();
          const pc = newCall(r, other);
          for (const kind of ['audio', 'video', 'video']) pc.addTransceiver(kind, { direction: 'sendrecv' });
          await sendTracks(r, pc);
          await pc.setLocalDescription(await pc.createOffer());
          await gathered(pc);
          if (room === r) await r.mineRef.set({ id: r.id, to: calling, call: callId, sdp: pc.localDescription.sdp });
        } else if (student.call === callId && r.pc?.signalingState === 'have-local-offer') {
          await r.pc.setRemoteDescription({ type: 'answer', sdp: student.sdp });
        }
      }));
    } else {
      let answered = null;
      listen(doc('teacher'), (s) => next(async () => {
        const teacher = s.data();
        if (!teacher) return hangUp(r, `Waiting for ${other}…`);
        if (teacher.to !== r.id || teacher.call === answered) return;
        answered = teacher.call;
        const pc = newCall(r, other);
        await pc.setRemoteDescription({ type: 'offer', sdp: teacher.sdp });
        pc.getTransceivers().forEach((t) => { t.direction = 'sendrecv'; });
        await sendTracks(r, pc);
        await pc.setLocalDescription(await pc.createAnswer());
        await gathered(pc);
        if (room === r) await r.mineRef.set({ id: r.id, call: answered, sdp: pc.localDescription.sdp });
      }));
    }
  };

  function newCall(r, other) {
    hangUp(r, `Connecting to ${other}…`);
    const pc = (r.pc = new RTCPeerConnection(RTC));
    const remote = new MediaStream();
    r.theirs.srcObject = remote;
    pc.ontrack = (e) => {
      if (pc.getTransceivers().indexOf(e.transceiver) === 2) r.remoteScreen = new MediaStream([e.track]);
      else remote.addTrack(e.track);
      r.layout();
    };
    pc.onconnectionstatechange = () => {
      if (r.pc !== pc) return;
      if (pc.connectionState === 'connected') r.say('Connected');
      if (pc.connectionState === 'disconnected') r.say(`Lost ${other}. Trying to reconnect…`);
      if (pc.connectionState === 'failed') r.say('Could not connect on this network. Leave and join again, or add a TURN server.');
    };
    return pc;
  }
  // Order matters and is the same on both sides: 0 microphone, 1 camera, 2 shared screen.
  const sendTracks = (r, pc) => {
    const tracks = [r.stream.getAudioTracks()[0] || null, r.cameraTrack(), r.screenTrack()];
    return Promise.all(pc.getTransceivers().map((t, i) => t.sender.replaceTrack(tracks[i])));
  };
  // Wait for network addresses so each side needs only one message (fewer Firestore writes).
  const gathered = (pc) => new Promise((done) => {
    if (pc.iceGatheringState === 'complete') return done();
    pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && done());
    setTimeout(done, 3000);
  });
  function hangUp(r, message) {
    r.pc?.close();
    r.pc = null;
    r.theirs.srcObject = null;
    r.remoteScreen = null;
    r.layout();
    r.say(message);
  }
  function leave() {
    const r = room;
    if (!r) return;
    room = null;
    r.stops.forEach((stop) => stop());
    r.mineRef?.delete().catch(() => {});
    if (r.screen && r.path) fs.doc(`${r.path}/live/share`).delete().catch(() => {});
    r.pc?.close();
    r.screen?.getTracks().forEach((t) => t.stop());
    r.stream.getTracks().forEach((t) => t.stop());
    r.view.remove();
  }
  addEventListener('pagehide', leave);
})();
