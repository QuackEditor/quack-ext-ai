// Quack's toolbar symbols use a 20-unit square centered at (10, 10).
// Keep the same strokes for the matching controls in cmd/quack/icons.go.
const paths = {
  clock: "M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0M10 7v3l3 2",
  down: "M6 8l4 4 4-4",
  right: "M8 6l4 4-4 4",
  left: "M12 6l-4 4 4 4",
  up: "M10 15V5M6 9l4-4 4 4",
  insert: "M15 5 5 15M5 8v7h7",
  close: "M6.5 6.5l7 7m-7 0 7-7",
  plus: "M5 10h10M10 5v10",
  check: "M5 10l4 4 6-8",
  pencil: "M4 16l1-4 8-8 3 3-8 8zM11 6l3 3",
  search: "M13.75 8.5a5.25 5.25 0 1 1-10.5 0 5.25 5.25 0 1 1 10.5 0M12.2 12.2 16 16",
  folder: "M3 15V5h5l2 2h7v8z",
  test: "M7 3h6M8 3v5l-4 7q-.5 2 1.5 2h9q2 0 1.5-2l-4-7V3M6 12h8",
  chat: "M5 4h10q2 0 2 2v6q0 2-2 2H9l-5 3v-3q-1-.5-1-2V6q0-2 2-2Z",
  archive: "M3 4h14v4H3zM4.5 8v8h11V8M8 11h4",
  restore: "M3 9h9a4 4 0 0 1 0 8H9M7 5 3 9l4 4",
  alert: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M10 6.5v4m0 2.8v.1",
  clip: "M16.5 9 9 16.5A4.6 4.6 0 0 1 2.5 10L10 2.5a3.1 3.1 0 0 1 4.4 4.4L7 14.3a1.6 1.6 0 0 1-2.2-2.2l7-7",
  shield: "M10 2.5 3.8 5v4q0 5.5 6.2 8.5Q16.2 14.5 16.2 9V5z",
  star: "m10 2 2.4 5 5.4.8-3.9 3.8.9 5.4-4.8-2.6L5.2 17l.9-5.4-3.9-3.8L7.6 7Z",
  reset: "M3 4v5h5M3 9a7 7 0 1 1 1.5 5",
  stop: "M5.5 5.5h9v9h-9z",
  terminal: "M4 3.5h12q2 0 2 2v9q0 2-2 2H4q-2 0-2-2v-9q0-2 2-2ZM6 7l3 3-3 3m5 0h3",
}

export function icon(name: keyof typeof paths) {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 20 20")
  svg.setAttribute("aria-hidden", "true")
  svg.classList.add(name)
  const path = document.createElementNS(ns, "path")
  path.setAttribute("d", paths[name])
  svg.append(path)
  return svg
}
