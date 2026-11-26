"use strict";
const output = document.querySelector("#visit-info");
function append(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  output.append(node);
  return node;
}
(async () => {
  try {
    const token = location.hash.slice(1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error();
    const response = await fetch("/api/play/visit-info/" + token, { credentials: "omit" });
    if (!response.ok) throw Error();
    const data = await response.json();
    output.replaceChildren();
    if (data.status) {
      append("p", data.status === "cancelled" ? "전시를 보러 가는 일정이 취소됐어요." : "방문이 끝났어요.");
      return;
    }
    append("h2", data.title);
    if (data.image) {
      const image = append("img", "");
      image.src = data.image;
      image.alt = "전시 사진";
      image.width = 220;
    }
    for (const value of [data.venue, data.easyExplanation, "방문 날짜 " + data.schedule.date,
      data.schedule.time && "만나는 시간 " + data.schedule.time,
      data.schedule.meeting && "만나는 장소 " + data.schedule.meeting,
      data.supplies && "준비물 " + data.supplies, data.instructions]) {
      if (value) append("p", value);
    }
    for (const [url, label] of [[data.officialDetail, "전시 공식 안내"], [data.officialVenue, "전시장 공식 홈페이지"]]) {
      if (!url) continue;
      const link = append("a", label);
      link.href = url;
      link.rel = "noreferrer";
      output.append(document.createElement("br"));
    }
  } catch {
    output.textContent = "이 방문 안내 링크를 열 수 없어요. 지원자에게 확인해 주세요.";
  }
})();
