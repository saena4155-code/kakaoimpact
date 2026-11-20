"use strict";
const $ = (s) => document.querySelector(s);
const slider = document.querySelector(".slider");
// 세션은 서버가 HttpOnly 쿠키(gw_session)로 관리한다. 브라우저 저장소에는 토큰을 두지 않는다.
// (이전 버전이 sessionStorage에 남긴 토큰이 있으면 지운다.)
try {
  sessionStorage.removeItem("gwittum-auth-token");
} catch {}
function view(name) {
  for (const n of ["login", "signup", "success", "signed"]) $("#" + n + "View").hidden = n !== name;
  $("#authExtra").hidden = !["login", "signup"].includes(name);
  $("#message").textContent = "";
}
async function api(path, method = "GET", data) {
  const headers = {};
  if (data) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/auth/" + path, {
    method,
    headers,
    credentials: "same-origin",
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "요청에 실패했습니다.");
  return result;
}
function fail(error) {
  $("#message").textContent = error.message || "오류가 발생했습니다.";
}
// 로그인 후 목적지는 서버가 정한다(next). 서버의 afterLogin() 한 곳만 바꾸면 흐름이 바뀐다.
function go(next) {
  location.assign(
    typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/explore#results",
  );
}
document
  .querySelectorAll("[data-view]")
  .forEach((button) => button.addEventListener("click", () => view(button.dataset.view)));
$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("[type=submit]");
  button.disabled = true;
  try {
    const f = new FormData(event.target);
    const r = await api("login", "POST", { email: f.get("email"), password: f.get("password") });
    go(r.next);
  } catch (e) {
    fail(e);
    button.disabled = false;
  }
});
$("#signupForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const f = new FormData(event.target);
  if (f.get("password") !== f.get("confirm")) return fail(Error("비밀번호가 일치하지 않습니다."));
  const button = event.target.querySelector("[type=submit]");
  button.disabled = true;
  try {
    const r = await api("register", "POST", {
      email: f.get("email"),
      password: f.get("password"),
      nickname: f.get("nickname"),
    });
    $("#startLink").href = r.next || "/explore#results";
    view("success");
  } catch (e) {
    fail(e);
  } finally {
    button.disabled = false;
  }
});
$("#logout").addEventListener("click", async () => {
  try {
    await api("logout", "POST");
  } catch (e) {
    fail(e);
    return;
  }
  view("login");
});
for (const id of ["google", "kakao"])
  $("#" + id).addEventListener("click", () => {
    location.assign("/api/oauth/" + id);
  });
// /auth로 직접 들어온 경우: 이미 로그인돼 있으면 계정 화면(로그아웃 버튼)을 보여준다.
api("me")
  .then((r) => {
    $("#hello").textContent = r.user.nickname + "님, 반가워요!";
    view("signed");
    slider.classList.add("show-auth");
  })
  .catch(() => {});

$("#enterLogin").addEventListener("click", () => {
  slider.classList.add("show-auth");
  history.replaceState(null, "", "#login");
});
$("#backIntro").addEventListener("click", () => {
  slider.classList.remove("show-auth");
  history.replaceState(null, "", location.pathname);
});
if (location.hash === "#login") slider.classList.add("show-auth");
if (new URLSearchParams(location.search).has("oauth_error")) {
  slider.classList.add("show-auth");
  $("#message").textContent = "소셜 로그인에 실패했거나 취소되었습니다. 설정을 확인해 주세요.";
}
