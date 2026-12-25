const root = document.documentElement;
const { embed, version } = root.dataset;

if (embed && window.parent !== window) {
  const main = document.querySelector("main");
  let lastHeight = 0;
  new ResizeObserver(() => {
    // Measure content independently of the height applied by the host.
    const height = Math.ceil(main.getBoundingClientRect().height);
    if (!height || height === lastHeight) return;
    lastHeight = height;
    window.parent.postMessage({ type: "trio-pith:resize", embed, height }, "*");
  }).observe(main);
}

if (embed !== "benchmarks") {
  const theme = document.getElementById("theme");
  if (embed === "playground") {
    document.querySelector("#playground > .row").append(theme);
  }
  function updateThemeIcon() {
    theme.textContent = root.classList.contains("dark") ? "☀" : "☾";
  }
  theme.onclick = () => {
    root.classList.toggle("dark");
    updateThemeIcon();
  };
  updateThemeIcon();
  import("./app.js" + version);
}
if (embed !== "playground") import("./charts.js" + version);
