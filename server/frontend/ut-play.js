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
  const STICKER = { like: "❤️", unsure: "❓", dislike: "❌" };
  const G = { summary: {}, loading: {}, failed: {}, seen: null };

  const timeText = (iso) =>
    iso
      ? new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
      : "";
  const titleOf = (s, id) => s.events[id]?.title || id;
  const titles = (s, ids) => ids.map((id) => titleOf(s, id)).join(", ");
  const prepTitles = { attendees: "동행자 조사", contact: "사전 연락", checklist: "체크리스트" };
  const contactItems = ["단체 관람 및 예약 가능 여부", "휠체어 이동 및 엘리베이터", "장애인 편의시설", "휴식 공간 및 화장실", "관람 지원 및 안내"];
  const defaultChecklist = ["단체 관람 및 예약 가능 여부", "방문 시간 및 인원 예약", "입장료 및 할인 확인", "이동·편의시설 확인", "참여자에게 일정 안내", "준비물 및 비상 연락처 확인"];

  function contactText(items) {
    return ["안녕하세요. 단체 관람을 계획하고 있어 아래 사항을 문의드립니다.", ...items.map((item) => "• " + item), "확인 부탁드립니다. 감사합니다."].join("\n");
  }

  function prepScreen(s, section) {
    const values = s.visitPrep?.[section] || [];
    const event = s.events[s.decision?.event_id];
    if (!event) return '<p>먼저 갈 전시를 정해 주세요.</p>';
    let fields;
    if (section === "attendees") {
      const choices = ["미정", "보호자와 함께 방문해요", "혼자 방문해요"];
      fields = s.participants.map((person) => {
        const saved = values.find((value) => value.startsWith(person.clientId + ":"))?.split(":")[1];
        return `<label class="field">${h(person.alias)}<select name="escort:${h(person.clientId)}">${choices.map((label, i) =>
          `<option value="${i}" ${String(i) === saved ? "selected" : ""}>${label}</option>`).join("")}</select></label>`;
      }).join("") + `<label class="field">동행 인원<input type="number" name="count" min="0" max="999" value="${h(values.find((value) => value.startsWith("count:"))?.slice(6) || "0")}"></label>
      <label class="field">추가로 확인할 내용<textarea name="note" maxlength="1000">${h(values.find((value) => value.startsWith("note:"))?.slice(5) || "")}</textarea></label>`;
    } else {
      const items = section === "contact" ? contactItems : [...new Set([...defaultChecklist, ...values.map((v) => v.slice(2))])];
      fields = `<div class="gwp-checks">${items.map((item) =>
        `<label><input type="checkbox" name="item" value="${h(item)}" ${values.includes(section === "contact" ? item : "1:" + item) ? "checked" : ""}> ${h(item)}</label>`).join("")}</div>`;
      fields += section === "contact"
        ? `<label class="field">메시지 미리보기<textarea name="preview" rows="6" readonly>${h(contactText(values))}</textarea></label><button type="button" class="btn outline" data-action="gwp-contact-copy">메시지 복사하기</button>`
        : `<label class="field">준비 항목 추가<input name="newItem" maxlength="100"></label>`;
    }
    return `<h2>${prepTitles[section]}</h2><p class="sub">${h(event.title)}</p><form id="gwp-prep-form" data-section="${section}">${fields}<button class="btn">저장하기</button></form>`;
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
      <details><summary>전시장 문의</summary><textarea readonly rows="6">${h(contactText(p.contact || []))}</textarea></details>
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
    if (name === "round-ready") {
      return `<section class="panel gwp gwp-flow"><h2 role="status">새로 고르기가 시작됐어요</h2>
        <p>${G.screen.roundNo}번째 고르기 · 전시 ${G.screen.count}개${G.screen.people ? ` · 받는 사람 ${G.screen.people}명` : ""}</p>
        <p>고른 참여자 화면에만 새 후보가 표시돼요.</p>${button("", "새 투표 결과 보기")}</section>`;
    } else if (name === "coordinate") {
      const lines = guideLines(s);
      const replyLabels = { like: "좋아요", dislike: "싫어요", think: "생각해 볼게요" };
      const replies = s.messageReplies || [];
      const unread = replies.filter((reply) => reply.reply && !reply.read_at);
      const read = replies.filter((reply) => reply.reply && reply.read_at);
      const waiting = replies.filter((reply) => !reply.reply);
      const replyRow = (reply) => `<li class="gwp-message-thread"><strong>${h(reply.alias)}</strong>
        <div class="gwp-message-bubble is-sent"><small>보낸 메시지</small>
        ${reply.event_id ? `<strong>${h(titleOf(s, reply.event_id))}</strong>` : ""}<p>${h(reply.message)}</p></div>
        ${reply.reply ? `<div class="gwp-message-bubble"><small>받은 답장</small><p>${h(replyLabels[reply.reply])}</p></div>` : '<p class="sub">답장을 기다리고 있어요.</p>'}
        ${reply.reply && !reply.read_at ? `<button class="btn outline" data-action="gwp-reply-read" data-id="${h(reply.id)}">읽음으로 표시</button>` : ""}</li>`;
      content = `<h2>전시 조율하기</h2><h3>확인이 필요한 사항</h3>
        ${lines.length ? `<ul class="gwp-guide">${lines.map((line) => `<li>${h(line)}</li>`).join("")}</ul>` : '<p>투표에서 확인된 조율 사항이 없어요.</p>'}
        <ul id="gwp-coordinate-access" class="gwp-guide" ${G.accessNotes?.length ? "" : "hidden"}>${(G.accessNotes || []).map((line) => `<li>${h(line)}</li>`).join("")}</ul>
        <h3>다른 전시 제안하기</h3>
        ${s.participants.length ? `<form id="gwp-message-form">
          ${s.participants.length === 1
            ? `<p class="sub">받는 사람 · ${h(s.participants[0].alias)}</p><input type="hidden" name="clientId" value="${h(s.participants[0].clientId)}">`
            : `<label class="field">받는 사람<select name="clientId" required><option value="">참여자를 선택해 주세요</option>${s.participants.map((person) =>
              `<option value="${h(person.clientId)}">${h(person.alias)}</option>`).join("")}</select></label>`}
          <label class="field">제안할 전시 <small>(선택 · 참여자가 눌러서 자세히 볼 수 있어요)</small><select name="eventId"><option value="">전시를 고르지 않아요</option>${Object.values(s.events).map((event) =>
            `<option value="${h(event.id)}">${h(event.title)}</option>`).join("")}</select></label>
          <label class="field">메시지 내용<textarea name="message" rows="5" required maxlength="1000" placeholder="제안할 전시와 이유를 적어 주세요."></textarea></label>
          <button class="btn">메시지 보내기</button>
        </form>` : "<p>메시지를 보내려면 먼저 참여자를 초대해 주세요.</p>"}
        <h3>주고받은 메시지</h3>
        ${unread.length ? `<p class="sub">안 읽은 답장 ${unread.length}건</p><ul class="gwp-guide gwp-replies">${unread.map(replyRow).join("")}</ul>`
          : `<p class="sub">${read.length ? "안 읽은 답장이 없어요." : "아직 받은 답장이 없어요."}</p>`}
        ${read.length ? `<details class="gwp-read-replies"><summary>읽은 답장 ${read.length}건</summary><ul class="gwp-guide gwp-replies">${read.map(replyRow).join("")}</ul></details>` : ""}
        ${waiting.length ? `<details open><summary>답장 대기 ${waiting.length}건</summary><ul class="gwp-replies">${waiting.map(replyRow).join("")}</ul></details>` : ""}
        <button class="btn outline" data-action="gwp-reload" data-id="${h(s.session.id)}">답장 새로고침</button>`;
    } else if (name === "prep") {
      const visit = s.events[s.decision?.event_id];
      content = `<h2>단체 방문 준비</h2>${visit ? `<h3>${h(visit.title)}</h3><p>참여자 ${s.participants.length}명</p>
        <label class="field">방문 날짜<input form="gwp-prep-date" type="date" name="date" value="${h(s.visitPrep?.date?.[0] || "")}"></label>
        <form id="gwp-prep-date"><button class="btn outline">날짜 저장</button></form>
        <h3>방문 준비 항목</h3><div class="gwp-actions">${Object.entries(prepTitles).map(([target, label]) => button(target, label)).join("")}</div>` : '<p>먼저 갈 전시를 정해 주세요.</p>'}`;
    } else {
      content = prepScreen(s, name);
    }
    const back = { attendees: "prep", contact: "prep", checklist: "prep" }[name] || "";
    return `<button class="back" data-action="gwp-screen" data-id="${back}">← 뒤로</button><section class="panel gwp gwp-flow">${content}</section>`;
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
          `<span class="gwp-chip"><span aria-hidden="true">${STICKER[answers[id]] || "·"}</span> ${h(titleOf(s, id))}</span>`,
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
  function decisionSection(s) {
    if (s.session.groupDeleted) return "";
    const current = s.rounds.at(-1);
    const d = s.decision;
    const label = d ? COPY.decisions[d.decision] + (d.event_id ? ` · ${titleOf(s, d.event_id)}` : "") : "";
    return `<section class="panel gwp"><h3>${COPY.decisionTitle}</h3>
      ${d ? `<p class="gw-explain-ok">${h(COPY.decisionNow(label))}${d.reason ? ` — ${h(d.reason)}` : ""}</p>` : ""}
      ${d?.decision === "visit" ? "" : `<form id="gwp-decision-form">
        <label class="field">${COPY.whichEvent}<select name="eventId" required><option value="">전시를 선택해 주세요</option>${current.eventIds
          .map(
            (id) =>
              `<option value="${h(id)}" ${d?.event_id === id ? "selected" : ""}>${h(titleOf(s, id))}</option>`,
          )
          .join("")}</select></label>
        <button class="btn">${COPY.saveDecision}</button>
      </form>`}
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
    return `<section class="panel gwp"><div class="gwp-actions">
      <button class="btn outline" data-action="gwp-screen" data-id="coordinate">조율하기</button>
    </div></section>` + responsesSection(s) + decisionSection(s) + roundSection(s);
  }

  // ── 동작 ───────────────────────────────────────────────────────────────
  // 처리했으면 true
  async function run(action, el) {
    const sessionId = S.results?.id;
    switch (action) {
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
      case "gwp-screen":
        G.screen = el.dataset.id ? { sessionId, name: el.dataset.id } : null;
        G.accessNotes = null;
        if (G.screen?.name === "coordinate") {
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
      case "gwp-reply-read":
        el.disabled = true;
        try {
          await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/replies/${encodeURIComponent(el.dataset.id)}/read`, {});
          await reload(sessionId);
        } finally {
          el.disabled = false;
        }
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
        form.reset();
        await reload(sessionId);
        alert("메시지를 보냈어요. 참여자는 받은 메시지에서 확인할 수 있어요.");
      } finally {
        button.disabled = false;
      }
      return true;
    }
    if (form.id === "gwp-prep-form" || form.id === "gwp-prep-date") {
      const section = form.dataset.section || "date";
      let values;
      if (section === "attendees") {
        values = [...fd].map(([key, value]) => key.replace(/^escort:/, "") + ":" + value);
      } else if (section === "checklist") {
        values = [...form.querySelectorAll('[name="item"]')].map((input) => (input.checked ? "1:" : "0:") + input.value);
        const item = fd.get("newItem").trim();
        if (item && !values.some((value) => value.slice(2) === item)) values.push("0:" + item);
      } else {
        values = section === "date" ? [fd.get("date")] : fd.getAll("item");
      }
      await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/visit-prep`, { section, values });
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
        });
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

  return { panel, screen, run, submit, browsingRound, returnToRound };
})();
