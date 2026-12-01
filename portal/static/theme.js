// Applies the stored or system color theme before the app renders, so the page
// doesn't flash light. A file rather than an inline script: the CSP forbids inline scripts.
const stored = localStorage.getItem("theme");
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
document.documentElement.classList.toggle("dark", stored === "dark" || (!stored && prefersDark));
