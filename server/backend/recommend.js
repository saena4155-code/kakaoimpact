// Explicit, auditable MVP taxonomy. No age-based preference assumptions.
const TAXONOMY = {
  nature: {
    label: "自然",
    words: ["자연", "풍경", "숲", "꽃", "바다", "산수", "정원"],
  },
  life: {
    label: "사람들의 삶",
    words: ["사람", "인물", "일상", "가족", "삶", "초상"],
  },
  history: {
    label: "옛날과 역사",
    words: ["역사", "전통", "유물", "조선", "근대", "고대"],
  },
  new: {
    label: "새로운 경험",
    words: ["실험", "미디어", "설치", "융합", "인터랙티브"],
  },
  music: {
    label: "음악",
    words: ["음악", "콘서트", "연주", "오케스트라", "클래식", "재즈"],
  },
  story: { label: "이야기", words: ["연극", "이야기", "희곡", "드라마"] },
};
TAXONOMY.nature.label = "자연과 풍경";
function rankEvents(events, interests, sort = "") {
  const chosen = [...new Set(interests)].filter((k) => TAXONOMY[k]);
  const output = events.map((e) => {
    if (!chosen.length) return e;
    const v = (k) => String(e.fields[k]?.value || "");
    const title = v("title"),
      description = v("description"),
      genre = v("genre");
    const matches = chosen.flatMap((id) => {
      const t = TAXONOMY[id];
      const semantic = e.features?.find((f) => f.id === id);
      if (semantic)
        return [
          {
            id,
            label: t.label,
            word: semantic.evidence,
            basis: "소개 원문 근거(Gemini 분류)",
          },
        ];
      const word = t.words.find((w) => [title, description, genre].some((s) => s.includes(w)));
      if (!word) return [];
      const basis = title.includes(word) ? "제목" : description.includes(word) ? "소개" : "분류";
      return [{ id, label: t.label, word, basis }];
    });
    return {
      ...e,
      recommendation: {
        score: matches.length,
        matches,
        reason: matches.length
          ? `${matches.map((m) => m.label).join(" · ")}을 선택하셨고, ${matches.map((m) => `${m.basis}에 ‘${m.word}’`).join(", ")}이 확인되어 먼저 보여드립니다.`
          : "선택한 관심과의 연결 근거는 아직 확인되지 않았습니다. 다른 후보로 함께 보여드립니다.",
      },
    };
  });
  // Explicit user date sorting takes precedence; recommendation is the default.
  if (chosen.length && !sort) output.sort((a, b) => b.recommendation.score - a.recommendation.score);
  return output;
}
module.exports = { rankEvents, TAXONOMY };
