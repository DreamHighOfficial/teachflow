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
    #classroom form{display:flex;gap:8px}#classroom form input{flex:1;min-width:0}`;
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
    r.videoTrack = () => (r.screen || r.stream).getVideoTracks()[0] || null;
    const swapVideo = () => r.pc?.getTransceivers().find((t) => t.receiver.track.kind === 'video')?.sender.replaceTrack(r.videoTrack());
    const share = button('Share screen', async () => {
      const stop = () => {
        r.screen?.getTracks().forEach((t) => t.stop());
        r.screen = null;
        share.textContent = 'Share screen';
        swapVideo();
      };
      if (r.screen) return stop();
      try {
        const screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
        if (room !== r) return screen.getTracks().forEach((t) => t.stop());
        r.screen = screen;
        screen.getVideoTracks()[0].onended = stop;
        share.textContent = 'Stop sharing';
        swapVideo();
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
      make('div', { className: 'videos' },
        make('figure', {}, r.theirs, make('figcaption', { textContent: other })),
        make('figure', {}, mine, make('figcaption', { textContent: `${name} (you)` }))),
      make('div', { className: 'card' }, make('h3', { textContent: 'Lesson board' }), board),
      make('div', { className: 'card' }, make('h3', { textContent: 'Chat' }), log, chat));
    document.body.append(r.view);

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
          for (const kind of ['audio', 'video']) pc.addTransceiver(kind, { direction: 'sendrecv' });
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
    pc.ontrack = (e) => remote.addTrack(e.track);
    pc.onconnectionstatechange = () => {
      if (r.pc !== pc) return;
      if (pc.connectionState === 'connected') r.say('Connected');
      if (pc.connectionState === 'disconnected') r.say(`Lost ${other}. Trying to reconnect…`);
      if (pc.connectionState === 'failed') r.say('Could not connect on this network. Leave and join again, or add a TURN server.');
    };
    return pc;
  }
  const sendTracks = (r, pc) => Promise.all(pc.getTransceivers().map((t) => {
    const kind = t.receiver.track.kind;
    return t.sender.replaceTrack(kind === 'video' ? r.videoTrack() : r.stream.getAudioTracks()[0]);
  }));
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
    r.say(message);
  }
  function leave() {
    const r = room;
    if (!r) return;
    room = null;
    r.stops.forEach((stop) => stop());
    r.mineRef?.delete().catch(() => {});
    r.pc?.close();
    r.screen?.getTracks().forEach((t) => t.stop());
    r.stream.getTracks().forEach((t) => t.stop());
    r.view.remove();
  }
  addEventListener('pagehide', leave);
})();
