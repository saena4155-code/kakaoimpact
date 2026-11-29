(() => {
  const key = "goruda-text-size";
  let large = false;
  try { large = localStorage.getItem(key) === "large"; } catch {}

  const apply = (participating) => {
    document.documentElement.classList.toggle("gw-large-text", participating && large);
  };
  const control = () => `<div class="gw-text-size" role="group" aria-label="글씨 크기">
    <span>글씨 크기</span>
    <div class="gw-text-size-options">
      <button type="button" data-text-size="normal" aria-pressed="${!large}">보통</button>
      <button type="button" data-text-size="large" aria-pressed="${large}">크게</button>
    </div>
  </div>`;

  document.addEventListener("click", (event) => {
    const button = event.target.closest(".gw-text-size button[data-text-size]");
    if (!button) return;
    large = button.dataset.textSize === "large";
    try { localStorage.setItem(key, large ? "large" : "normal"); } catch {}
    apply(true);
    for (const option of document.querySelectorAll(".gw-text-size button[data-text-size]"))
      option.setAttribute("aria-pressed", String(option.dataset.textSize === (large ? "large" : "normal")));
  });
  window.GWTextSize = { apply, control };
})();
