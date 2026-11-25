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
    linksTitle: "👤 참여자 링크",
    linksHelp: "한 사람마다 개인 링크를 만들어 카톡으로 보내요. 받은 사람은 가입 없이 바로 골라요.",
    aliasLabel: "부를 이름(별칭)",
    aliasPlaceholder: "예: 민지",
    makeLink: "링크 만들기",
    shareKakao: "💬 카톡으로 보내기",
    copyLink: "링크 복사",
    copyMessage: "안내 문구까지 복사",
    thisDevice: "📱 이 기기에서 고르기",
    newLink: "새 링크",
    copied: "복사했어요. 카카오톡 대화창에 붙여 넣어 주세요.",
    message: (alias, url, until) =>
      `${alias}님, 가고 싶은 전시를 골라 주세요.\n아래 링크를 누르면 바로 시작해요.\n${url}\n(링크는 ${until}까지 쓸 수 있어요)`,
    deviceConfirm: (alias) =>
      `이 기기에서 ${alias}님이 고르도록 화면을 바꿀까요?\n다 고르면 '이 기기에서 나가기'를 눌러 돌아와요.`,
    responsesTitle: "🗂️ 응답 현황",
    roundLabel: (n) => `${n}번째 고르기`,
    notYet: "아직 보내지 않았어요",
    viaAccount: "계정",
    olderRounds: "이전 고르기 기록",
    noParticipants: "아직 초대한 참여자가 없어요. 위에서 링크를 만들거나 참여 코드를 전달해 주세요.",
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
    reason: "이유·메모",
    reasonHelp: "보류하거나 가지 않을 때는 이유를 꼭 적어 주세요.",
    saveDecision: "결정 기록하기",
    history: "결정 기록",
    roundTitle: "🔁 다시 고르기",
    roundHelp: "고를 후보를 다시 정해 새로 고르게 해요. 이전 응답은 기록으로 남아요.",
    keep: "이번 후보에서 남길 것",
    add: "새로 넣을 후보 (전시 찾기에서 담은 후보)",
    addEmpty:
      "담아 둔 새 후보가 없어요. ‘전시 찾기’에서 후보를 담으면 여기에 보여요. 쉬운 설명이 있어야 넣을 수 있어요.",
    roundReason: "다시 고르는 이유(선택)",
    makeRound: "새로 고르기 시작",
    loading: "참여자 정보를 불러오는 중…",
    retry: "다시 불러오기",
  };
  const STICKER = { like: "❤️", unsure: "❓", dislike: "❌" };
  const G = { summary: {}, loading: {}, failed: {}, lastLink: null, seen: null };

  const dateText = (iso) => (iso ? new Date(iso).toLocaleDateString("ko-KR", { month: "long", day: "numeric" }) : "");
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

  function screen(d) {
    if (G.screen?.sessionId !== d.id) return "";
    const s = G.summary[d.id];
    if (!s) return panel(d);
    const { name } = G.screen;
    const button = (target, label) => `<button class="btn outline" data-action="gwp-screen" data-id="${target}">${label}</button>`;
    let content;
    if (name === "invite") {
      content = `<h2>초대 링크 생성</h2>${linksSection(s)}`;
    } else if (name === "coordinate") {
      const lines = [...guideLines(s), ...(G.accessNotes || [])];
      const replyLabels = { like: "좋아요", dislike: "싫어요", think: "생각해 볼게요" };
      const replies = (s.messageReplies || []).map((reply) => `<li><strong>${h(reply.alias)} · ${h(replyLabels[reply.reply])}</strong>
        ${reply.event_id ? `<p>${h(titleOf(s, reply.event_id))}</p>` : ""}<p class="sub">${h(reply.message)}</p></li>`).join("");
      content = `<h2>전시 조율하기</h2><h3>확인이 필요한 사항</h3>
        ${lines.length ? `<ul class="gwp-guide">${lines.map((line) => `<li>${h(line)}</li>`).join("")}</ul>` : '<p>투표에서 확인된 조율 사항이 없어요.</p>'}
        <form id="gwp-coordinate-form"><fieldset class="gwp-checks"><legend>어떤 방향으로 조율할까요?</legend>
          <label><input type="radio" name="direction" value="propose" required> 다른 전시 제안하기</label>
          <label><input type="radio" name="direction" value="talk" required> 당사자와 먼저 이야기하기</label>
        </fieldset><button class="btn" ${s.participants.length ? "" : "disabled"}>메시지 작성하기</button></form>
        ${s.participants.length ? "" : "<p>메시지를 보내려면 먼저 참여자를 초대해 주세요.</p>"}
        <h3>받은 답장</h3>
        ${replies ? `<ul class="gwp-guide">${replies}</ul>` : "<p>아직 받은 답장이 없어요.</p>"}
        <button class="btn outline" data-action="gwp-reload" data-id="${h(s.session.id)}">답장 새로고침</button>`;
    } else if (name === "compose") {
      content = `<h2>메시지 작성</h2><form id="gwp-message-form">
        <label class="field">받는 사람<select name="clientId" required>${s.participants.map((person) =>
          `<option value="${h(person.clientId)}">${h(person.alias)}</option>`).join("")}</select></label>
        ${G.screen.direction === "propose" ? `<label class="field">제안할 전시<select name="eventId" required>
          <option value="">전시를 골라 주세요</option>${Object.values(s.events).map((event) =>
            `<option value="${h(event.id)}">${h(event.title)}</option>`).join("")}</select></label>` : ""}
        <label class="field">메시지 내용<textarea name="message" rows="5" required maxlength="1000"></textarea></label>
        <button class="btn">메시지 보내기</button></form>`;
    } else if (name === "prep") {
      const visit = s.events[s.decision?.event_id];
      content = `<h2>단체 방문 준비</h2>${visit ? `<h3>${h(visit.title)}</h3><p>참여자 ${s.participants.length}명</p>
        <label class="field">방문 날짜<input form="gwp-prep-date" type="date" name="date" value="${h(s.visitPrep?.date?.[0] || "")}"></label>
        <form id="gwp-prep-date"><button class="btn outline">날짜 저장</button></form>
        <h3>방문 준비 항목</h3><div class="gwp-actions">${Object.entries(prepTitles).map(([target, label]) => button(target, label)).join("")}</div>` : '<p>먼저 갈 전시를 정해 주세요.</p>'}`;
    } else {
      content = prepScreen(s, name);
    }
    const back = { compose: "coordinate", attendees: "prep", contact: "prep", checklist: "prep" }[name] || "";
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
  function linkBox(link) {
    return `<div class="gwp-linkbox" role="status">
      <strong>${h(link.alias)}님 링크</strong>
      <div class="invite-link">${h(link.url)}</div>
      <p class="sub">${h(dateText(link.expiresAt))}까지 여러 번 쓸 수 있어요.</p>
      <div class="gwp-actions">
        <button class="btn" data-action="gwp-share">${COPY.shareKakao}</button>
        <button class="btn outline" data-action="gwp-copy">${COPY.copyLink}</button>
        <button class="btn outline" data-action="gwp-copy-message">${COPY.copyMessage}</button>
        <button class="btn outline" data-action="gwp-device-url">${COPY.thisDevice}</button>
      </div></div>`;
  }
  function linksSection(s) {
    const open = s.session.status === "open";
    const rows = s.participants
      .map(
        (
          p,
        ) => `<li class="gwp-person"><div><b>${h(p.alias)}</b>${p.viaAccount ? ` <small class="gwp-tag">${COPY.viaAccount}</small>` : ""}
          <small class="sub">${p.current ? "✓ 보냈어요 " + h(timeText(p.current.at)) + (p.current.edits ? ` · ${p.current.edits}번 고침` : "") : COPY.notYet}${p.linkExpiresAt ? " · 링크 " + h(dateText(p.linkExpiresAt)) + "까지" : ""}</small></div>
          ${!p.viaAccount && open ? `<div class="gwp-person-actions"><button class="gw-edit-inline" data-action="gwp-relink" data-id="${h(p.clientId)}">${COPY.newLink}</button><button class="gw-edit-inline" data-action="gwp-device" data-id="${h(p.clientId)}">${COPY.thisDevice}</button></div>` : ""}</li>`,
      )
      .join("");
    return `<section class="panel gwp"><h3>${COPY.linksTitle}</h3><p class="sub">${COPY.linksHelp}</p>
      ${rows ? `<ul class="gwp-people">${rows}</ul>` : ""}
      ${
        open
          ? `<form id="gwp-add-form" class="gwp-inline-form"><label class="field">${COPY.aliasLabel}<input name="alias" maxlength="24" required placeholder="${COPY.aliasPlaceholder}" autocomplete="off"></label><button class="btn">${COPY.makeLink}</button></form>`
          : `<p class="sub">투표가 종료되어 새 링크를 만들 수 없어요. 아래 ‘다시 고르기’로 다시 열 수 있어요.</p>`
      }
      ${G.lastLink && G.lastLink.sessionId === s.session.id ? linkBox(G.lastLink) : ""}</section>`;
  }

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
    const rows = s.participants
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
    const current = s.rounds.at(-1);
    const allIds = [...new Set(s.rounds.flatMap((r) => r.eventIds))];
    const d = s.decision;
    const label = d ? COPY.decisions[d.decision] + (d.event_id ? ` · ${titleOf(s, d.event_id)}` : "") : "";
    return `<section class="panel gwp"><h3>${COPY.decisionTitle}</h3>
      ${d ? `<p class="gw-explain-ok">${h(COPY.decisionNow(label))}${d.reason ? ` — ${h(d.reason)}` : ""}</p>` : ""}
      <form id="gwp-decision-form">
        <fieldset class="gwp-radios"><legend class="sr-only">결정</legend>${Object.entries(COPY.decisions)
          .map(
            ([k, t]) =>
              `<label><input type="radio" name="decision" value="${k}" ${d?.decision === k ? "checked" : ""} required> ${t}</label>`,
          )
          .join("")}</fieldset>
        <label class="field">${COPY.whichEvent}<select name="eventId"><option value="">선택 안 함</option>${allIds
          .map(
            (id) =>
              `<option value="${h(id)}" ${d?.event_id === id ? "selected" : ""}>${h(titleOf(s, id))}${current.eventIds.includes(id) ? "" : " (이전 후보)"}</option>`,
          )
          .join("")}</select></label>
        <label class="field">${COPY.reason}<textarea name="reason" rows="3" maxlength="500"></textarea></label>
        <p class="sub">${COPY.reasonHelp}</p>
        <button class="btn">${COPY.saveDecision}</button>
      </form>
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
    const extra = S.selected.filter((id) => !current.eventIds.includes(id));
    return `<section class="panel gwp"><h3>${COPY.roundTitle}</h3><p class="sub">${COPY.roundHelp}</p>
      <form id="gwp-round-form">
        <fieldset class="gwp-checks"><legend>${COPY.keep}</legend>${current.eventIds
          .map((id) => `<label><input type="checkbox" name="eventIds" value="${h(id)}"> ${h(titleOf(s, id))}</label>`)
          .join("")}</fieldset>
        <fieldset class="gwp-checks"><legend>${COPY.add}</legend>${
          extra.length
            ? extra
                .map(
                  (id) =>
                    `<label><input type="checkbox" name="eventIds" value="${h(id)}" checked> ${h(basketTitle(id))}</label>`,
                )
                .join("")
            : `<p class="sub">${COPY.addEmpty}</p>`
        }</fieldset>
        <label class="field">${COPY.roundReason}<input name="reason" maxlength="500" autocomplete="off"></label>
        <button class="btn outline">${COPY.makeRound}</button>
      </form></section>`;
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
      <button class="btn outline" data-action="gwp-screen" data-id="invite">초대 링크 생성</button>
      <button class="btn outline" data-action="gwp-screen" data-id="coordinate">조율하기</button>
      ${s.decision?.decision === "visit" ? '<button class="btn outline" data-action="gwp-screen" data-id="prep">단체 방문 준비</button>' : ""}
    </div></section>` + responsesSection(s) + decisionSection(s) + roundSection(s);
  }

  // ── 동작 ───────────────────────────────────────────────────────────────
  async function share(link) {
    const text = COPY.message(link.alias, link.url, dateText(link.expiresAt));
    if (navigator.share) {
      try {
        await navigator.share({ title: "고루다 · 함께 골라요", text });
        return;
      } catch (e) {
        if (e.name === "AbortError") return;
      }
    }
    await navigator.clipboard.writeText(text);
    alert(COPY.copied);
  }
  async function issueLink(clientId) {
    const sessionId = S.results.id;
    const res = await post(`/api/play/clients/${encodeURIComponent(clientId)}/links`, { sessionId });
    return { ...res.link, alias: res.client.alias, clientId, sessionId };
  }
  function useThisDevice(link) {
    if (!confirm(COPY.deviceConfirm(link.alias))) return;
    location.href = link.url;
  }

  // 처리했으면 true
  async function run(action, el) {
    const sessionId = S.results?.id;
    switch (action) {
      case "gwp-screen":
        G.screen = el.dataset.id ? { sessionId, name: el.dataset.id } : null;
        G.accessNotes = null;
        render();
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
          render();
        }
        return true;
      case "gwp-contact-copy":
        await navigator.clipboard.writeText(el.form.elements.preview.value);
        alert("문의 메시지를 복사했어요.");
        return true;
      case "gwp-reload":
        await reload(el.dataset.id);
        return true;
      case "gwp-share":
        await share(G.lastLink);
        return true;
      case "gwp-copy":
        await navigator.clipboard.writeText(G.lastLink.url);
        alert(COPY.copied);
        return true;
      case "gwp-copy-message":
        await navigator.clipboard.writeText(
          COPY.message(G.lastLink.alias, G.lastLink.url, dateText(G.lastLink.expiresAt)),
        );
        alert(COPY.copied);
        return true;
      case "gwp-device-url":
        useThisDevice(G.lastLink);
        return true;
      case "gwp-relink":
        G.lastLink = await issueLink(el.dataset.id);
        await reload(sessionId);
        return true;
      case "gwp-device":
        useThisDevice(await issueLink(el.dataset.id));
        return true;
    }
    return false;
  }

  async function submit(form) {
    const sessionId = S.results?.id;
    if (!sessionId) return false;
    const fd = new FormData(form);
    if (form.id === "gwp-coordinate-form") {
      G.screen = { sessionId, name: "compose", direction: fd.get("direction") };
      render();
      return true;
    }
    if (form.id === "gwp-message-form") {
      await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/message`, {
        clientId: fd.get("clientId"), eventId: fd.get("eventId"), message: fd.get("message"),
      });
      G.screen = null;
      render();
      alert("메시지를 보냈어요. 참여자는 받은 메시지에서 확인할 수 있어요.");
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
    if (form.id === "gwp-add-form") {
      const res = await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/participants`, {
        alias: String(fd.get("alias") || "").trim(),
      });
      G.lastLink = { ...res.link, alias: res.client.alias, clientId: res.client.id, sessionId };
      await reload(sessionId);
      return true;
    }
    if (form.id === "gwp-decision-form") {
      const decision = fd.get("decision");
      await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/decisions`, {
        decision,
        eventId: decision === "visit" ? fd.get("eventId") : null,
        reason: String(fd.get("reason") || "").trim(),
      });
      await reload(sessionId);
      return true;
    }
    if (form.id === "gwp-round-form") {
      const eventIds = fd.getAll("eventIds");
      await post(`/api/play/sessions/${encodeURIComponent(sessionId)}/rounds`, {
        eventIds,
        reason: String(fd.get("reason") || "").trim(),
      });
      S.results = await api("/api/ut/results/" + encodeURIComponent(sessionId));
      await reload(sessionId);
      return true;
    }
    return false;
  }

  document.addEventListener("change", (event) => {
    const form = event.target.form;
    if (form?.id === "gwp-prep-form" && form.dataset.section === "contact") {
      form.elements.preview.value = contactText(new FormData(form).getAll("item"));
    }
  });

  return { panel, screen, run, submit };
})();
