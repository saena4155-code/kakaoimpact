"use strict";
// ─────────────────────────────────────────────────────────────────────────────
// [B 라인] 지원자 화면(/ut) 투표 결과 아래에 붙는 패널
//   ① 참여자 링크: 가입 없이 들어오는 개인 링크 만들기, 카톡으로 보내기, 이 기기에서 고르기
//   ② 응답 현황: 최신 라운드의 확정된 응답(이전 라운드는 기록으로)
//   ③ 조율 안내 + 방문 결정: 방문 / 보류 / 이번엔 안 가요 + 이유 (자동 확정 없음)
//   ④ 다시 고르기: 기존 후보 일부 + 새 후보로 새 라운드
// ut.js의 전역(S, api, post, h, render, alertError)을 쓴다. ut.js 다음에 불러온다.
// ─────────────────────────────────────────────────────────────────────────────
const GWPlay = (() => {
  const COPY = {
    responsesTitle: "🗂️ 응답 현황",
    roundLabel: (n) => `${n}번째 고르기`,
    notYet: "아직 보내지 않았어요",
    viaAccount: "계정",
    olderRounds: "이전 고르기 기록",
    noParticipants: "아직 초대한 참여자가 없어요. 그룹 관리에서 개인 링크를 만들어 주세요.",
    guideWaiting: (names) => `아직 보내지 않은 분: ${names}`,
    guideNoLike: (name) =>
      `${name}님은 이번 후보 중에서 가고 싶은 곳을 아직 찾지 못했어요. 다른 후보를 섞어 다시 골라 볼 수 있어요.`,
    guideMultiLike: (name, titles) =>
      `${name}님은 여러 곳(${titles})이 좋다고 했어요. 어떤 점이 좋았는지 함께 이야기해 보세요.`,
    guideAll: (titles) => `모두 좋아요를 붙인 곳: ${titles}`,
    guideDislike: (titles) => `싫어요가 있는 곳: ${titles}. 이유를 들어 보면 좋아요.`,
    decisionTitle: "📍 방문 결정",
    decisions: { visit: "방문해요", hold: "보류해요", skip: "이번엔 안 가요" },
    decisionNow: (label) => `지금 결정: ${label}`,
    whichEvent: "방문할 곳",
    saveDecision: "결정 기록하기",
    history: "결정 기록",
    roundTitle: "🔁 다시 고르기",
    roundHelp: "고를 후보를 다시 정해 새로 고르게 해요. 이전 응답은 기록으로 남아요.",
    keep: "이번 후보에서 남길 것",
    add: "새로 넣을 후보",
    roundReason: "다시 고르는 이유(선택)",
    roundTo: "받는 사람",
    roundToNone: "다시 고르기를 받을 사람을 한 명 이상 골라 주세요.",
    makeRound: "새로 고르기 시작",
    loading: "참여자 정보를 불러오는 중…",
    retry: "다시 불러오기",
  };
  const STICKER = { like: "♥", unsure: "?", dislike: "×" };
  const G = { summary: {}, loading: {}, failed: {}, seen: null, replies: [], reads: new Set() };
  const replyLabels = { like: "좋아요", dislike: "싫어요", think: "생각해 볼게요" };
  const replyOrder = (a, b) => Date.parse(b.replied_at || b.created_at) - Date.parse(a.replied_at || a.created_at) || b.id - a.id;
  const unreadReplies = () => G.replies.filter((reply) => reply.reply && !reply.read_at && !G.reads.has(reply.id));
  const unreadCount = () => unreadReplies().length;
  const conversationKey = (reply) => JSON.stringify([reply.sessionId, reply.client_id, reply.event_id || ""]);

  async function refreshReplies(worker) {
    if (G.replyOwner !== worker.id) {
      G.replyOwner = worker.id;
      G.replies = [];
      G.reads.clear();
    }
    const { items } = await api("/api/ut/sessions");
    const active = items.filter((item) => !item.groupDeleted);
    const rows = new Map();
    for (let i = 0; i < active.length; i += 4) {
      const summaries = await Promise.all(active.slice(i, i + 4).map(async ({ id }) => {
        try { return await api("/api/play/sessions/" + encodeURIComponent(id)); }
        catch (error) {
          if (error.status && [403, 404].includes(error.status)) return null;
          throw error;
        }
      }));
      if (S.user?.id !== worker.id) return;
      for (const summary of summaries) {
        if (!summary || summary.session.groupDeleted) continue;
        const list = document.getElementById("gw-coordinate-threads");
        if (list && G.screen?.name === "threads" && G.screen.sessionId === summary.session.id) {
          G.summary[summary.session.id] = summary;
          const html = threadList(summary);
          if (list.innerHTML !== html) list.innerHTML = html;
        }
        for (const reply of summary.messageReplies || []) {
          rows.set(reply.id, { ...reply, sessionId: summary.session.id, event: summary.events[reply.event_id] });
        }
      }
    }
    if (S.user?.id === worker.id) G.replies = [...rows.values()].sort(replyOrder).map((reply) =>
      G.reads.has(reply.id) && !reply.read_at ? { ...reply, read_at: reply.replied_at } : reply);
  }

  async function openThread(sessionId, messageId, returnPage) {
    const workerId = S.user?.id;
    const fromPage = S.page;
    const [summary, results] = await Promise.all([
      api("/api/play/sessions/" + encodeURIComponent(sessionId)),
      api("/api/ut/results/" + encodeURIComponent(sessionId)),
    ]);
    if (S.user?.id !== workerId || S.page !== fromPage) return;
    const item = summary.messageReplies?.find((reply) => String(reply.id) === messageId);
    if (summary.session.groupDeleted || !item) throw Error("이 조율 메시지를 열 수 없어요.");
    const shown = { sessionId, name: "thread", clientId: item.client_id, eventId: item.event_id || "", returnPage };
    G.summary[sessionId] = summary;
    G.seen = results;
    G.screen = shown;
    S.results = results;
    S.page = "resultDetail";
    render();
    window.scrollTo(0, 0);
    if (document.hidden || !app.querySelector(".wire-result-subpage")) return;
    const unread = summary.messageReplies.filter((reply) => reply.reply && !reply.read_at &&
      reply.client_id === shown.clientId && (reply.event_id || "") === shown.eventId);
    const receipts = await Promise.allSettled(unread.map(async (reply) => {
      await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/replies/${encodeURIComponent(reply.id)}/read`, {});
      if (S.user?.id !== workerId) return;
      G.reads.add(reply.id);
      reply.read_at = reply.replied_at;
    }));
    if (S.user?.id !== workerId) return;
    updateWorkerAlerts();
    if (G.screen === shown && receipts.some(({ status }) => status === "rejected"))
      alertError(Error("일부 답장을 읽음으로 표시하지 못했어요. 대화를 다시 열어 주세요."));
  }

  function homeReplyCard() {
    const replies = unreadReplies();
    if (!replies.length) return "";
    const latest = replies[0];
    const multiple = new Set(replies.map(conversationKey)).size > 1;
    return `<button class="gw-reply-home-card" data-action="${multiple ? "open-worker-alerts" : "gwp-open-reply"}" data-id="${h(latest.id)}">
      <span class="gw-reply-icon" aria-hidden="true">✉</span><span><strong>조율하기에 새 답장이 도착했어요!</strong>
      <small>${multiple ? `읽지 않은 답장 ${replies.length}개` : `${h(latest.alias)}님이 메시지를 보냈어요.`}</small></span><span aria-hidden="true">›</span></button>`;
  }

  function replyNotifications() {
    return G.replies.filter((item) => item.reply).map((item) => ({
      time: item.replied_at,
      html: `<button class="gw-worker-alert-row${item.read_at || G.reads.has(item.id) ? "" : " is-unread"}" data-action="gwp-open-reply" data-id="${h(item.id)}">
        <span class="gw-reply-icon" aria-hidden="true">✉</span><span><strong>${h(item.alias)}님의 조율하기 답장</strong><small>${h(replyLabels[item.reply])}</small></span>
        <time datetime="${h(item.replied_at)}">${h(notificationTime(item.replied_at))}</time></button>`,
    }));
  }

  function threadList(s) {
    const conversations = new Map();
    const rows = (s.messageReplies || []).map((item) => ({ ...item, sessionId: s.session.id })).sort(replyOrder);
    for (const item of rows) {
      const key = conversationKey(item);
      if (!conversations.has(key)) conversations.set(key, { item, unread: 0 });
      if (item.reply && !item.read_at && !G.reads.has(item.id)) conversations.get(key).unread++;
    }
    return `<div class="gw-worker-alert-list">${[...conversations.values()].map(({ item, unread }) => {
      const event = s.events[item.event_id];
      return `<button class="gw-worker-alert-row${unread ? " is-unread" : ""}" data-action="gwp-open-thread" data-id="${h(item.id)}">
        ${event?.image ? `<img src="${h(event.image)}" alt="">` : '<span class="gw-reply-icon" aria-hidden="true">✉</span>'}
        <span><strong>${h(item.alias)}</strong><small>${h(event?.title || "전시를 지정하지 않은 대화")}</small><small>${h(replyLabels[item.reply] || item.message)}</small></span>
        <span><time>${h(notificationTime(item.replied_at || item.created_at))}</time>${unread ? `<span class="gw-unread-count" aria-label="읽지 않은 답장 ${unread}개">${unread}</span>` : ""}</span></button>`;
    }).join("") || '<p class="sub">아직 주고받은 메시지가 없어요.</p>'}</div>`;
  }


  const timeText = (iso) =>
    iso
      ? new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
      : "";
  const titleOf = (s, id) => s.events[id]?.title || id;
  const titles = (s, ids) => ids.map((id) => titleOf(s, id)).join(", ");
  const contactItems = ["단체 관람 및 예약 가능 여부", "휠체어 이동 및 엘리베이터", "장애인 편의시설", "휴식 공간 및 화장실", "관람 지원 및 안내"];
  const defaultChecklist = ["단체 관람 및 예약 가능 여부", "방문 시간 및 인원 예약", "입장료 및 할인 확인", "이동·편의시설 확인", "참여자에게 일정 안내", "준비물 및 비상 연락처 확인"];

  function contactText(items) {
    return ["안녕하세요. 단체 관람을 계획하고 있어 아래 사항을 문의드립니다.", ...items.map((item) => "• " + item), "확인 부탁드립니다. 감사합니다."].join("\n");
  }

  function contactScreen(s) {
    const values = s.visitPrep?.contact || [];
    return `<h2>사전 연락</h2><form id="gwp-prep-form" data-section="contact">
      <div class="gwp-checks">${contactItems.map((item) =>
        `<label><input type="checkbox" name="item" value="${h(item)}" ${values.includes(item) ? "checked" : ""}> ${h(item)}</label>`).join("")}</div>
      <label class="field">메시지 미리보기<textarea name="preview" rows="6" readonly>${h(contactText(values))}</textarea></label>
      <button type="button" class="btn outline" data-action="gwp-contact-copy">메시지 복사하기</button><button class="btn">저장하기</button></form>`;
  }

  function shareVisitView(s) {
    const share = G.visitShare?.sessionId === s.session.id ? G.visitShare : null;
    return `<div class="gwp-actions">
      <button class="btn outline" data-action="gwp-visit-share">방문 일정 공유하기</button>
      ${share ? `<img class="gw-qr-image" src="${h(share.image)}" alt="보호자용 방문 안내 QR코드">
        <button class="btn outline" data-action="gwp-copy-visit">링크 복사</button>
        <button class="btn outline" data-action="gwp-native-visit">휴대폰으로 공유</button>
        <button class="btn outline" data-action="gwp-copy-visit-text">방문 안내 메시지 복사</button>
        <button class="btn ghost" data-action="gwp-revoke-visit">공유 링크 폐기</button>` : ""}
    </div>`;
  }

  function integratedPrep(s) {
    if (!s.visitCard) return "<p>먼저 갈 전시를 정해 주세요.</p>";
    const p = s.visitPrep || {};
    const escorts = ["미정", "보호자와 함께 방문해요", "혼자 방문해요", "복지사와 함께 방문해요", "기타 동행자"];
    const checklist = [...new Set([...defaultChecklist, ...(p.checklist || []).map((item) => item.slice(2))])];
    return `<h2>방문 준비</h2><h3>${h(s.visitCard.title)}</h3><p>${h(s.visitCard.venue)} · ${h(s.visitCard.period)}</p>
    <form id="gwp-integrated-prep" data-period="${h(s.visitCard.period)}">
      <h3>방문 일정</h3>
      <label class="field">방문 날짜<input required type="date" name="date" value="${h(p.date?.[0] || "")}"></label>
      <p data-visit-warning class="sub" role="status"></p>
      <label class="field">만나는 시간<input type="time" name="time" value="${h(p.time || "")}"></label>
      <label class="field">만나는 장소<input name="meeting" maxlength="1000" value="${h(p.meeting || "")}"></label>
      <label class="field">방문 상태<select name="status">${Object.entries({planned:"방문 예정",completed:"방문 완료",cancelled:"방문 취소"}).map(([value, label]) =>
        `<option value="${value}" ${p.status === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <label class="field">실제 방문 날짜 <small>방문 완료 시 입력</small><input type="date" name="actualDate" value="${h(p.actualDate || "")}"></label>
      <label class="field">취소 사유 <small>선택</small><textarea name="cancellationReason" maxlength="1000">${h(p.cancellationReason || "")}</textarea></label>
      <h3>참여자 및 동행자</h3>
      ${s.participants.map((person) => {
        const id = h(person.clientId);
        const saved = p.visitParticipants?.find((row) => row.id === person.clientId);
        const legacy = p.attendees?.find((row) => row.startsWith(person.clientId + ":"))?.split(":")[1];
        return `<fieldset class="gwp-checks"><legend>${h(person.alias)}</legend>
        <label><input type="checkbox" name="attendee" value="${id}" ${saved ? "checked" : ""}> 방문 예정</label>
        <label><input type="checkbox" name="actualAttendee" value="${id}" ${p.actualAttendees?.includes(person.clientId) ? "checked" : ""}> 실제로 참석했어요</label>
        <label class="field">동행자<select name="escort:${id}">${escorts.map((label, i) =>
          `<option value="${i}" ${(saved?.escort || legacy) === String(i) ? "selected" : ""}>${label}</option>`).join("")}</select></label>
        <label class="field">동행자 이름 또는 관계<input name="note:${id}" maxlength="100" value="${h(saved?.note || "")}"></label></fieldset>`;
      }).join("")}
      <h3>방문 체크리스트</h3><p data-visit-progress class="sub">${checklist.filter((item) => p.checklist?.includes("1:" + item)).length}/${checklist.length} 완료</p>
      <div class="gwp-checks">${checklist.map((item) => `<label><input name="item" type="checkbox" value="${h(item)}" ${p.checklist?.includes("1:" + item) ? "checked" : ""}> ${h(item)}</label>`).join("")}</div>
      <label class="field">준비 항목 추가<input name="newItem" maxlength="100"></label>
      <h3>추가 확인 내용</h3>
      <label class="field">지원자 내부 메모<textarea name="internal" maxlength="1000">${h(p.internal ?? p.attendees?.find((row) => row.startsWith("note:"))?.slice(5) ?? "")}</textarea></label>
      <details><summary>전시장 문의</summary><textarea readonly rows="6">${h(contactText(p.contact || []))}</textarea><button type="button" class="btn outline" data-action="gwp-screen" data-id="contact">문의 항목 편집</button></details>
      <h3>방문 일정 공유</h3>
      <label class="field">공유용 준비물<textarea name="supplies" maxlength="1000">${h(p.supplies || "")}</textarea></label>
      <label class="field">공유용 추가 안내<textarea name="instructions" maxlength="1000">${h(p.instructions || "")}</textarea></label>
      <p role="alert" data-visit-error></p>
      <button class="btn">방문 준비 저장하기</button>
    </form>${s.visitSchedule?.status === "planned" ? shareVisitView(s) : ""}`;
  }

  function screen(d) {
    if (G.screen?.sessionId !== d.id) return "";
    const s = G.summary[d.id];
    if (!s) return panel(d);
    const { name } = G.screen;
    const button = (target, label) => `<button class="btn outline" data-action="gwp-screen" data-id="${target}">${label}</button>`;
    let content;
    if (name === "threads") return `<section class="wire-visit-flow"><div class="wire-title"><button class="back" data-action="gwp-screen" data-id="coordinate" aria-label="뒤로">‹</button><strong>조율하기</strong></div><div id="gw-coordinate-threads">${threadList(s)}</div></section>`;
    if (name === "person" || name === "thread") {
      const person = s.participants.find((entry) => entry.clientId === G.screen.clientId);
      if (!person) return "";
      const current = s.rounds.at(-1);
      const threads = (s.messageReplies || []).filter((item) => item.client_id === person.clientId && (item.event_id || "") === G.screen.eventId);
      const clock = (value) => value ? new Date(value).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
      const thread = threads.slice().reverse().map((item) => {
        const event = s.events[item.event_id];
        return `<li class="gwp-message-thread"><div class="wire-chat-row is-sent"><small>${h(clock(item.created_at))}</small><div class="gwp-message-bubble is-sent">${event ? `<button class="wire-chat-event" data-action="result-event-detail" data-id="${h(item.event_id)}">${event.image ? `<img src="${h(event.image)}" alt="">` : '<span class="wire-visit-thumb" aria-hidden="true"></span>'}<span><strong>${h(titleOf(s,item.event_id))}</strong><small>전시 자세히 보기</small></span></button>` : ""}<p>${h(item.message)}</p></div></div>
          ${item.reply ? `<div class="wire-chat-row"><div class="gwp-message-bubble"><p><span class="wire-vote-symbol ${item.reply === "think" ? "unsure" : h(item.reply)}" aria-hidden="true">${STICKER[item.reply === "think" ? "unsure" : item.reply] || ""}</span> ${h(replyLabels[item.reply])}</p></div><small>${h(clock(item.replied_at))}</small></div>` : '<p class="sub">답장을 기다리고 있어요.</p>'}</li>`;
      }).join("");
      const exit = name === "thread" ? "gwp-thread-exit" : "gwp-screen";
      return `<section class="wire-visit-flow wire-result-subpage"><div class="wire-title"><button class="back" data-action="${exit}" data-id="" aria-label="뒤로">‹</button><strong>${name === "person" ? "참여자별 응답" : h(person.alias)}</strong><button class="back wire-result-close" data-action="${exit}" data-id="${name === "thread" ? "close" : ""}" aria-label="닫기">×</button></div>
        ${name === "person" ? `<div class="wire-visit-choice wire-person-identity"><span class="wire-result-avatar" aria-hidden="true"></span><strong>${h(person.alias)}</strong></div><h3>선택한 전시</h3>${person.current ? answerChips(s,current.eventIds,person.current.answers) : `<p class="sub">${COPY.notYet}</p>`}<button class="btn wire-add wire-flow-bottom" data-action="gwp-coordinate-person" data-id="${h(person.clientId)}">조율하기</button>` : `<ul class="gwp-replies">${thread || "<li>메시지가 없어요.</li>"}</ul><button class="btn wire-primary wire-flow-bottom" data-action="gwp-screen" data-id="${s.decision?.decision === "visit" ? "prep" : "visit-select"}">${s.decision?.decision === "visit" ? "방문 준비하기" : "방문 결정하기"}</button>`}</section>`;
    }
    if (name === "visit-select" || name === "visit-ready") {
      const header = `<div class="wire-title"><button class="back" data-action="gwp-screen" data-id="" aria-label="뒤로">‹</button><strong>방문 결정</strong></div>`;
      if (name === "visit-ready") return `<section class="wire-visit-flow">${header}<div class="wire-vote-success">${workerVoteCharacter(true)}<h3>전시 방문이 결정됐어요!</h3>${s.visitSchedule ? `<p>${h([s.visitSchedule.date, s.visitSchedule.time].filter(Boolean).join(" "))}</p>` : ""}<p class="sub">방문할 전시가 참여자의 화면에도 보여요.</p></div><button class="btn wire-primary" data-action="page" data-value="home">홈으로 돌아가기</button></section>`;
      const choices = s.rounds.at(-1).eventIds.map((id) => visitChoice(s, id, "eventId", s.decision?.event_id === id, true)).join("");
      return `<section class="wire-visit-flow">${header}<form id="gwp-decision-form">${choices}<fieldset class="wire-visit-choices wire-visit-date"><legend>언제 방문할까요?</legend>
        <label class="field">방문 날짜<input type="date" name="date" required></label>
        <label class="field">방문 시간 (선택)<input type="time" name="time"></label>
      </fieldset><button class="btn wire-primary">${COPY.saveDecision}</button></form></section>`;
    }
    if (name === "message-ready") return `<section class="wire-visit-flow wire-result-subpage"><div class="wire-title"><button class="back" data-action="gwp-screen" data-id="coordinate" aria-label="뒤로">‹</button><strong>조율하기</strong><button class="back wire-result-close" data-action="gwp-screen" data-id="" aria-label="닫기">×</button></div><div class="wire-vote-success">${workerVoteCharacter(true)}<h3>메시지를 보냈어요!</h3><p class="sub">참여자의 응답을 기다려보세요.</p></div><button class="btn wire-add" data-action="gwp-screen" data-id="threads">메시지 확인하기</button><button class="btn wire-primary" data-action="page" data-value="home">홈으로 돌아가기</button></section>`;
    if (name === "round-ready") {
      return `<section class="panel gwp gwp-flow"><h2 role="status">새로 고르기가 시작됐어요</h2>
        <p>${G.screen.roundNo}번째 고르기 · 전시 ${G.screen.count}개${G.screen.people ? ` · 받는 사람 ${G.screen.people}명` : ""}</p>
        <p>고른 참여자 화면에만 새 후보가 표시돼요.</p>${button("", "새 투표 결과 보기")}</section>`;
    } else if (name === "coordinate") {
      const lines = guideLines(s);
      content = `<h3>확인이 필요한 사항</h3>
        ${lines.length ? `<ul class="gwp-guide">${lines.map((line) => `<li>${h(line)}</li>`).join("")}</ul>` : '<p>투표에서 확인된 조율 사항이 없어요.</p>'}
        <ul id="gwp-coordinate-access" class="gwp-guide" ${G.accessNotes?.length ? "" : "hidden"}>${(G.accessNotes || []).map((line) => `<li>${h(line)}</li>`).join("")}</ul>
        ${s.participants.length ? `<form id="gwp-message-form">
          ${s.participants.length === 1
            ? `<p class="sub">받는 사람 · ${h(s.participants[0].alias)}</p><input type="hidden" name="clientId" value="${h(s.participants[0].clientId)}">`
            : `<label class="field">받는 사람<select name="clientId" required><option value="">참여자를 선택해 주세요</option>${s.participants.map((person) =>
              `<option value="${h(person.clientId)}" ${G.screen.clientId === person.clientId ? "selected" : ""}>${h(person.alias)}</option>`).join("")}</select></label>`}
          <fieldset class="wire-visit-choices"><legend>제안할 전시</legend><label class="wire-visit-choice"><span>전시를 고르지 않아요</span><input type="radio" name="eventId" value="" checked></label>${Object.values(s.events).map((event) => visitChoice(s,event.id,"eventId")).join("")}</fieldset>
          <label class="field">메시지 내용<textarea name="message" rows="5" required maxlength="1000" placeholder="제안할 전시와 이유를 적어 주세요."></textarea></label>
          <button class="btn wire-primary">보내기</button>
        </form>` : "<p>메시지를 보내려면 먼저 참여자를 초대해 주세요.</p>"}
        <button class="btn outline" data-action="gwp-screen" data-id="threads">메시지 확인하기${(s.messageReplies || []).some((item) => item.reply && !item.read_at && !G.reads.has(item.id)) ? " · 새 답장" : ""}</button>`;
    } else if (name === "prep") {
      content = integratedPrep(s);
    } else if (name === "contact") {
      content = contactScreen(s);
    } else return "";
    const back = name === "contact" ? "prep" : "";
    return `<div class="wire-title"><button class="back" data-action="gwp-screen" data-id="${back}" aria-label="뒤로">‹</button><strong>${name === "coordinate" ? "조율하기" : name === "prep" ? "방문 준비" : "연락처"}</strong><button class="back wire-result-close" data-action="gwp-screen" data-id="" aria-label="닫기">×</button></div><section class="gwp gwp-flow ${name === "coordinate" ? "wire-coordinate" : ""}">${content}</section>`;
  }

  async function load(sessionId) {
    if (G.loading[sessionId]) return;
    G.loading[sessionId] = true;
    try {
      G.summary[sessionId] = await api("/api/play/sessions/" + encodeURIComponent(sessionId));
      G.failed[sessionId] = "";
    } catch (e) {
      G.failed[sessionId] = e.message || String(e);
    } finally {
      G.loading[sessionId] = false;
      if (S.page === "resultDetail") render();
    }
  }
  async function reload(sessionId) {
    delete G.summary[sessionId];
    await load(sessionId);
  }

  // ── ① 참여자 링크 ───────────────────────────────────────────────────────
  // ── ② 응답 현황 ─────────────────────────────────────────────────────────
  function answerChips(s, eventIds, answers) {
    return `<div class="gwp-chips">${eventIds
      .map(
        (id) =>
          `<span class="gwp-chip"><span class="wire-vote-symbol ${h(answers[id] || "")}" aria-hidden="true">${STICKER[answers[id]] || "·"}</span><span class="sr-only">${h(({ like: "좋아요", dislike: "싫어요", unsure: "모르겠어요" })[answers[id]] || "응답 전")}</span> ${h(titleOf(s, id))}</span>`,
      )
      .join("")}</div>`;
  }
  function responsesSection(s) {
    const current = s.rounds.at(-1);
    // 다시 고르기를 일부에게만 보냈으면 그 사람들만 보여 준다
    const rows = s.participants
      .filter((p) => !current.recipientIds || current.recipientIds.includes(p.clientId))
      .map(
        (p) =>
          `<li class="gwp-person-block"><b>${h(p.alias)}</b>${p.current ? answerChips(s, current.eventIds, p.current.answers) : `<p class="sub">${COPY.notYet}</p>`}</li>`,
      )
      .join("");
    const older = s.rounds.slice(0, -1).reverse();
    const history = older.length
      ? `<details class="gwp-history"><summary>${COPY.olderRounds}</summary>${older
          .map(
            (r) =>
              `<div class="gwp-old-round"><strong>${COPY.roundLabel(r.no)}</strong>${
                s.participants
                  .filter((p) => p.rounds[r.id])
                  .map(
                    (p) =>
                      `<div><small>${h(p.alias)}</small>${answerChips(s, r.eventIds, p.rounds[r.id].answers)}</div>`,
                  )
                  .join("") || '<p class="sub">응답 없음</p>'
              }</div>`,
          )
          .join("")}</details>`
      : "";
    return `<section class="panel gwp"><h3>${COPY.responsesTitle} · ${COPY.roundLabel(current.no)}</h3>${current.reason ? `<p class="sub">${h(current.reason)}</p>` : ""}
      ${rows ? `<ul class="gwp-people">${rows}</ul>` : `<p class="sub">${COPY.noParticipants}</p>`}${history}</section>`;
  }

  // ── ③ 조율 안내 + 방문 결정 ─────────────────────────────────────────────
  function guideLines(s) {
    const c = s.cases;
    const lines = [];
    if (c.waiting.length) lines.push(COPY.guideWaiting(c.waiting.join(", ")));
    for (const name of c.noLike) lines.push(COPY.guideNoLike(name));
    for (const m of c.multiLike) lines.push(COPY.guideMultiLike(m.alias, titles(s, m.eventIds)));
    if (c.responded > 1 && c.likedByAll.length) lines.push(COPY.guideAll(titles(s, c.likedByAll)));
    if (c.dislikedBySomeone.length) lines.push(COPY.guideDislike(titles(s, c.dislikedBySomeone)));
    return lines;
  }
  function visitChoice(s, id, name, checked = false, required = false) {
    const event = s.events[id];
    return `<label class="wire-visit-choice">${event?.image ? `<img src="${h(event.image)}" alt="">` : `<span class="wire-visit-thumb" aria-hidden="true"></span>`}<span><strong>${h(titleOf(s,id))}</strong><small>${h([event?.period,event?.venue].filter(Boolean).join(" · "))}</small></span><input type="radio" name="${name}" value="${h(id)}" ${checked ? "checked" : ""} ${required ? "required" : ""}></label>`;
  }
  function decisionSection(s) {
    if (s.session.groupDeleted) return "";
    const d = s.decision;
    const label = d ? COPY.decisions[d.decision] + (d.event_id ? ` · ${titleOf(s, d.event_id)}` : "") : "";
    return `<section class="panel gwp"><h3>${COPY.decisionTitle}</h3>
      ${d ? `<p class="gw-explain-ok">${h(COPY.decisionNow(label))}${d.reason ? ` — ${h(d.reason)}` : ""}</p>` : ""}
      ${d?.decision === "visit" ? "" : `<button class="btn wire-primary" data-action="gwp-screen" data-id="visit-select">방문 결정하기</button>`}
      ${s.visitSchedule ? `<p>${h(s.visitCard?.venue || "")} · ${h(s.visitSchedule.date)} ${h(s.visitSchedule.time)} · 참여 예정 ${s.visitPrep.visitParticipants?.length ?? "미정"}명</p>
      <p>${({planned:"방문 예정", completed:"방문 완료", cancelled:"방문 취소"})[s.visitSchedule.status]} ${s.visitSchedule.status === "planned" && s.visitSchedule.days >= 0 ? " · " + (s.visitSchedule.days ? "D-" + s.visitSchedule.days : "D-day") : ""} · 준비 ${(s.visitPrep.checklist || []).filter((item) => item.startsWith("1:")).length}/${(s.visitPrep.checklist || []).length}</p>` : d?.decision === "visit" ? "<p>방문 날짜를 정해 주세요.</p>" : ""}
      ${d?.decision === "visit" ? '<button class="btn outline" data-action="gwp-screen" data-id="prep">방문 준비하기</button>' : ""}${s.visitSchedule?.status === "planned" ? shareVisitView(s) : ""}
      ${
        s.decisions.length
          ? `<details class="gwp-history"><summary>${COPY.history}</summary><ul class="gwp-log">${s.decisions
              .map(
                (x) =>
                  `<li>${h(timeText(x.created_at))} · ${h(COPY.decisions[x.decision])}${x.event_id ? " · " + h(titleOf(s, x.event_id)) : ""}${x.reason ? " — " + h(x.reason) : ""}</li>`,
              )
              .join("")}</ul></details>`
          : ""
      }</section>`;
  }

  // ── ④ 다시 고르기 ───────────────────────────────────────────────────────
  function basketTitle(id) {
    const e = S.details[id] || S.events.find((x) => x.id === id);
    return e?.fields?.title?.value || id;
  }
  function roundSection(s) {
    const current = s.rounds.at(-1);
    const draft = G.roundDraft?.sessionId === s.session.id && G.roundDraft.roundNo === current.no ? G.roundDraft : null;
    const extra = draft?.extra || S.selected.filter((id) => !current.eventIds.includes(id));
    const candidate = (id, name, selected) =>
      `<label><input type="checkbox" name="eventIds" value="${h(id)}" ${selected ? "checked" : ""}> ${h(name)}</label>`;
    return `<section class="panel gwp"><h3>${COPY.roundTitle}</h3><p class="sub">${COPY.roundHelp}</p>
      <form id="gwp-round-form">
        <fieldset class="gwp-checks"><legend>${COPY.keep}</legend>${current.eventIds.map((id) => candidate(id, titleOf(s, id), draft?.checked.has(id))).join("")}</fieldset>
        <fieldset class="gwp-checks"><legend>${COPY.add}</legend>
          ${extra.map((id) => candidate(id, basketTitle(id), !draft || draft.checked.has(id))).join("")}
          <button type="button" class="btn outline" data-action="gwp-round-browse">전시 추가하기</button>
        </fieldset>
        <label class="field">${COPY.roundReason}<input name="reason" value="${h(draft?.reason || "")}" maxlength="500" autocomplete="off"></label>
        ${roundRecipients(s, draft)}
        <button type="submit" class="btn outline">${COPY.makeRound}</button>
        <div data-round-feedback aria-live="polite"></div>
      </form></section>`;
  }

  // 받는 사람: 이 투표에 초대된 참여자 중에서 고른다(처음에는 모두 선택).
  function roundRecipients(s, draft) {
    const people = s.participants;
    const chosen = (id) => (draft?.recipients ? draft.recipients.has(id) : true);
    const group = s.session.groupName
      ? `<label class="field">보낼 그룹<select disabled><option>${h(s.session.groupName)} · 참여자 ${people.length}명</option></select></label>`
      : "";
    return `<h3>${COPY.roundTo}</h3>${group}<div class="wire-recipients gwp-round-recipients">${
      people.length
        ? `<label class="wire-select-all"><strong>모두 참여</strong><input type="checkbox" name="roundRecipientAll" ${people.every((p) => chosen(p.clientId)) ? "checked" : ""}></label>` +
          people.map((p) => `<label><span class="wire-avatar" aria-hidden="true">${h(p.alias.slice(0, 1))}</span><strong>${h(p.alias)}</strong><input type="checkbox" name="roundRecipient" value="${h(p.clientId)}" ${chosen(p.clientId) ? "checked" : ""}></label>`).join("")
        : '<p class="sub">이 투표에 참여자가 없어요.</p>'
    }</div>`;
  }

  function browsingRound() {
    return !!G.roundDraft?.browsing && G.roundDraft.sessionId === S.results?.id;
  }

  function rememberRound(form, summary) {
    const round = summary.rounds.at(-1);
    const fields = new FormData(form);
    const current = round.eventIds;
    G.roundDraft = {
      sessionId: summary.session.id, roundNo: round.no, current, browsing: true,
      reason: fields.get("reason"),
      checked: new Set(fields.getAll("eventIds")),
      recipients: new Set(fields.getAll("roundRecipient")),
      extra: [...form.querySelectorAll('[name="eventIds"]')].map((input) => input.value).filter((id) => !current.includes(id)),
    };
  }

  function returnToRound(event) {
    if (!browsingRound()) return false;
    const draft = G.roundDraft;
    if (event) {
      S.details[event.id] = event;
      if (!draft.current.includes(event.id) && !draft.extra.includes(event.id)) draft.extra.push(event.id);
      draft.checked.add(event.id);
    }
    draft.browsing = false;
    S.page = "resultDetail";
    render();
    document.getElementById("gwp-round-form")?.scrollIntoView({ block: "start" });
    return true;
  }

  // ut.js resultsDetailView()가 부른다
  function peopleView(d) {
    const s = G.summary[d.id];
    if (!s) return "";
    const current = s.rounds.at(-1);
    return s.participants.filter((person) => !current.recipientIds || current.recipientIds.includes(person.clientId)).map((person) => `<button class="wire-visit-choice wire-result-person" data-action="gwp-person" data-id="${h(person.clientId)}"><span class="wire-result-avatar" aria-hidden="true"></span><strong>${h(person.alias)}</strong><span class="wire-response-state ${person.current ? "" : "is-waiting"}">${person.current ? "응답 완료" : "응답 전"}</span></button>`).join("") || "<p>참여자가 없어요.</p>";
  }
  function panel(d) {
    // 결과를 새로 불러올 때마다(S.results가 바뀔 때) 요약도 새로 받는다
    if (G.seen !== d) {
      G.seen = d;
      delete G.summary[d.id];
      G.failed[d.id] = "";
    }
    const s = G.summary[d.id];
    if (!s) {
      if (G.failed[d.id])
        return `<section class="panel gwp"><p class="error" role="alert">${h(G.failed[d.id])}</p><button class="btn outline" data-action="gwp-reload" data-id="${h(d.id)}">${COPY.retry}</button></section>`;
      load(d.id);
      return `<section class="panel gwp"><p class="sub">${COPY.loading}</p></section>`;
    }
    if (S.resultMode === "participant") return "";
    const visit = s.decision?.decision === "visit";
    return `<details class="wire-result-tools"><summary>투표 및 방문 관리</summary>
      ${d.status === "open" ? `<button class="btn outline" data-action="close-session" data-id="${h(d.id)}">투표 끝내기</button>` : '<button class="btn outline" data-action="result-mode" data-value="shared">결과 함께 보기</button>'}
      ${responsesSection(s)}${decisionSection(s)}${roundSection(s)}</details>
      <div class="wire-result-actions"><button class="btn wire-add" data-action="gwp-screen" data-id="coordinate">조율하기</button>
      ${s.session.groupDeleted ? "" : `<button class="btn wire-primary" data-action="gwp-screen" data-id="${visit ? "prep" : "visit-select"}">${visit ? "방문 준비하기" : "방문 결정하기"}</button>`}</div>
      `;
  }

  // ── 동작 ───────────────────────────────────────────────────────────────
  // 처리했으면 true
  async function run(action, el) {
    const sessionId = S.results?.id;
    switch (action) {
      case "gwp-open-reply": {
        const row = G.replies.find((reply) => String(reply.id) === el.dataset.id);
        if (!row) throw Error("이 알림을 다시 확인해 주세요.");
        await openThread(row.sessionId, el.dataset.id, S.page);
        return true;
      }
      case "gwp-open-thread":
        await openThread(sessionId, el.dataset.id, "threads");
        return true;
      case "gwp-thread-exit": {
        const { returnPage } = G.screen;
        G.screen = returnPage === "threads" && el.dataset.id !== "close" ? { sessionId, name: "threads" } : null;
        if (returnPage !== "threads") S.page = returnPage;
        render();
        window.scrollTo(0, 0);
        return true;
      }
      case "gwp-round-browse": {
        rememberRound(el.form, G.summary[sessionId]);
        S.page = "search";
        render();
        await search();
        return true;
      }
      case "gwp-round-return":
        return returnToRound();
      case "gwp-round-edit":
        rememberRound(el.form, G.summary[sessionId]);
        await openExplanationEditor(el.dataset.id);
        return true;
      case "gwp-visit-share":
      case "gwp-revoke-visit":
      case "gwp-copy-visit":
      case "gwp-copy-visit-text":
      case "gwp-native-visit": {
        const id = S.results?.id;
        if (!id) return true;
        const path = "/api/play/sessions/" + encodeURIComponent(id) + "/visit-share";
        if (action === "gwp-visit-share") {
          G.visitShare = { sessionId: id, ...(await post(path, {})) };
          render();
        } else if (action === "gwp-revoke-visit") {
          if (!confirm("보호자에게 보낸 안내 링크를 폐기할까요?")) return true;
          await api(path, { method: "DELETE" });
          G.visitShare = null;
          render();
        } else {
          const url = G.visitShare.url;
          const s = G.summary[id];
          const text = [s.visitCard.title, s.visitSchedule.date, s.visitSchedule.time, s.visitSchedule.meeting, url].filter(Boolean).join("\n");
          if (action === "gwp-native-visit" && navigator.share) await navigator.share({ title: "고루다 방문 안내", url });
          else await navigator.clipboard.writeText(action === "gwp-copy-visit-text" ? text : url);
        }
        return true;
      }
      case "gwp-person":
      case "gwp-coordinate-person":
        G.screen = { sessionId, name: action === "gwp-person" ? "person" : "coordinate", clientId: el.dataset.id };
        render();
        window.scrollTo(0,0);
        return true;
      case "gwp-screen":
        G.screen = el.dataset.id ? { sessionId, name: el.dataset.id } : null;
        G.accessNotes = null;
        if (G.screen?.name === "threads") {
          await reload(sessionId);
        } else if (G.screen?.name === "coordinate") {
          const shown = G.screen;
          await reload(sessionId);
          if (G.screen !== shown || S.results?.id !== sessionId) return true;
          const eventIds = G.summary[sessionId]?.rounds.at(-1)?.eventIds || [];
          const details = await Promise.allSettled(eventIds.map((id) => api("/api/events/" + encodeURIComponent(id))));
          if (G.screen !== shown || S.results?.id !== sessionId) return true;
          G.accessNotes = details.flatMap((result) => {
            if (result.status !== "fulfilled") return [];
            const event = result.value;
            const unavailable = ACCESS_ITEMS.filter(([key]) => {
              const entry = event.accessibility?.items?.[key];
              return accessStatus(entry && typeof entry === "object" ? entry.status : entry)[1] === "unavailable";
            }).map(([, , name]) => name);
            return unavailable.length ? [`${val(event, "title")} · 이용 불가로 등록된 항목: ${unavailable.join(", ")}`] : [];
          });
          const notes = document.getElementById("gwp-coordinate-access");
          if (notes) {
            notes.innerHTML = G.accessNotes.map((line) => `<li>${h(line)}</li>`).join("");
            notes.hidden = !G.accessNotes.length;
          }
        } else render();
        return true;
      case "gwp-contact-copy":
        await navigator.clipboard.writeText(el.form.elements.preview.value);
        alert("문의 메시지를 복사했어요.");
        return true;
      case "gwp-reload":
        await reload(el.dataset.id);
        return true;
    }
    return false;
  }

  app.addEventListener("input", (event) => {
    const form = event.target.closest("#gwp-integrated-prep");
    if (!form) return;
    form.dataset.dirty = "1";
    const [start, end] = form.dataset.period.split(" ~ ");
    const date = form.elements.date.value;
    form.querySelector("[data-visit-warning]").textContent = date && start && end && (date < start || date > end)
      ? "선택한 날짜가 전시 기간 밖이에요. 일정을 확인해 주세요." : "";
    const items = [...form.querySelectorAll('[name="item"]')];
    form.querySelector("[data-visit-progress]").textContent = items.filter((item) => item.checked).length + "/" + items.length + " 완료";
  });

  async function submit(form) {
    const sessionId = S.results?.id;
    if (!sessionId) return false;
    const fd = new FormData(form);
    if (form.id === "gwp-integrated-prep") {
      const button = form.querySelector("button");
      if (button.disabled) return true;
      button.disabled = true;
      const checklist = [...form.querySelectorAll('[name="item"]')].map((input) => (input.checked ? "1:" : "0:") + input.value);
      const newItem = fd.get("newItem").trim();
      if (newItem && !checklist.some((item) => item.slice(2) === newItem)) checklist.push("0:" + newItem);
      try {
        await post("/api/play/sessions/" + encodeURIComponent(sessionId) + "/visit-prep", {
          section: "all", actualDate: fd.get("actualDate"), actualAttendees: fd.getAll("actualAttendee"), cancellationReason: fd.get("cancellationReason"), date: fd.get("date"), time: fd.get("time"), meeting: fd.get("meeting"),
          status: fd.get("status"), internal: fd.get("internal"), instructions: fd.get("instructions"), supplies: fd.get("supplies"), checklist,
          attendees: fd.getAll("attendee").map((id) => ({ id, escort: fd.get("escort:" + id), note: fd.get("note:" + id) })),
        });
        G.screen = null;
        await reload(sessionId);
      } catch (err) {
        form.querySelector("[data-visit-error]").textContent = err.message;
      } finally {
        button.disabled = false;
      }
      return true;
    }
    if (form.id === "gwp-message-form") {
      const button = form.querySelector("button");
      if (button.disabled) return true;
      button.disabled = true;
      try {
        await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/message`, {
          clientId: fd.get("clientId"), message: fd.get("message"), eventId: fd.get("eventId") || undefined,
        });
        G.screen = { name: "message-ready", sessionId };
        await reload(sessionId);
      } finally {
        button.disabled = false;
      }
      return true;
    }
    if (form.id === "gwp-prep-form") {
      await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/visit-prep`, { section: "contact", values: fd.getAll("item") });
      await reload(sessionId);
      alert("방문 준비 내용을 저장했어요.");
      return true;
    }
    if (form.id === "gwp-decision-form") {
      const button = form.querySelector("button");
      if (button.disabled) return true;
      button.disabled = true;
      try {
        await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/decisions`, {
          decision: "visit",
          eventId: fd.get("eventId"),
          date: fd.get("date"),
          time: fd.get("time"),
        });
        G.screen = { name: "visit-ready", sessionId };
        await reload(sessionId);
      } finally {
        button.disabled = false;
      }
      return true;
    }
    if (form.id === "gwp-round-form") {
      const eventIds = fd.getAll("eventIds");
      const feedback = form.querySelector("[data-round-feedback]");
      if (eventIds.length < 1 || eventIds.length > 10) {
        feedback.textContent = "새 후보를 1~10개 골라 주세요.";
        return true;
      }
      const recipientIds = fd.getAll("roundRecipient");
      if (!recipientIds.length) {
        feedback.textContent = COPY.roundToNone;
        return true;
      }
      const button = form.querySelector('button[type="submit"]');
      if (button.disabled) return true;
      button.disabled = true;
      feedback.textContent = "";
      try {
        const sent = new Set(G.summary[sessionId].rounds.flatMap((round) => round.eventIds));
        const missing = (await Promise.all(eventIds.filter((id) => !sent.has(id)).map(async (id) => {
          const result = await api("/api/worker/explanations/" + encodeURIComponent(id));
          return result.text?.trim() ? null : id;
        }))).filter(Boolean);
        if (missing.length) {
          feedback.innerHTML = '<p class="error">새 후보의 쉬운 설명을 저장한 뒤 다시 시작해 주세요.</p>' +
            missing.map((id) => `<button type="button" class="btn outline" data-action="gwp-round-edit" data-id="${h(id)}">${h(basketTitle(id))} · 쉬운 설명 작성</button>`).join("");
          return true;
        }
        const result = await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/rounds`, {
          eventIds,
          reason: String(fd.get("reason") || "").trim(),
          recipientIds,
        });
        G.roundDraft = null;
        G.screen = { sessionId, name: "round-ready", roundNo: result.roundNo, count: eventIds.length, people: recipientIds.length };
        render();
        S.results = await api("/api/ut/results/" + encodeURIComponent(sessionId));
        await reload(sessionId);
      } catch (error) {
        if (feedback.isConnected) feedback.textContent = error.message;
        else throw error;
      } finally {
        button.disabled = false;
      }
      return true;
    }
    return false;
  }

  document.addEventListener("change", (event) => {
    const form = event.target.form;
    if (form?.id === "gwp-round-form" && ["roundRecipient", "roundRecipientAll"].includes(event.target.name)) {
      const all = form.querySelector('[name="roundRecipientAll"]');
      const people = [...form.querySelectorAll('[name="roundRecipient"]')];
      if (event.target === all) people.forEach((input) => { input.checked = all.checked; });
      all.checked = people.every((input) => input.checked);
    }
    if (form?.id === "gwp-prep-form" && form.dataset.section === "contact") {
      form.elements.preview.value = contactText(new FormData(form).getAll("item"));
    }
  });

  return { panel, peopleView, screen, run, submit, browsingRound, returnToRound, refreshReplies, unreadCount, homeReplyCard, replyNotifications };
})();
