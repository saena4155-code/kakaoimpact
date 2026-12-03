"use strict";

const signupPasswordChecks = {
  length: (value) => value.length >= 8 && value.length <= 15 && !/[^!-~]/.test(value),
  letters: (value) => (value.match(/[A-Za-z]/g) || []).length >= 3,
  digits: (value) => (value.match(/[0-9]/g) || []).length >= 3,
  symbol: (value) => /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(value),
};

function showSignupPasswordChecks(input) {
  let valid = true;
  for (const item of input.form.querySelectorAll("[data-password-rule]")) {
    const met = signupPasswordChecks[item.dataset.passwordRule](input.value);
    const status = item.querySelector("strong");
    const label = !input.value ? "" : met ? " · 충족" : " · 미충족";
    if (status.textContent !== label) status.textContent = label;
    item.classList.toggle("is-met", met);
    valid = valid && met;
  }
  return valid;
}

document.addEventListener("input", (event) => {
  if (event.target.matches?.("[data-signup-password]")) showSignupPasswordChecks(event.target);
});

document.addEventListener("change", (event) => {
  const toggle = event.target;
  if (!toggle.matches?.("[data-show-signup-password]")) return;
  const password = toggle.form.querySelector("[data-signup-password]");
  if (password) password.type = toggle.checked ? "text" : "password";
});

document.addEventListener("submit", (event) => {
  const input = event.target.querySelector("[data-signup-password]");
  if (!input || showSignupPasswordChecks(input)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  input.focus();
}, true);
