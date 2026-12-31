const welcome = document.querySelector<HTMLElement>("#welcome")!
const button = welcome.querySelector<HTMLButtonElement>(".symbol")!
const duck = button.querySelector("#peek")!
const head = duck.querySelector("#head")!
const wing = duck.querySelector("#wing")!
const ticks = duck.querySelector("#ticks")!
const eyes = Array.from(head.querySelectorAll("ellipse"), eye => ({
  eye, radius: Number(eye.getAttribute("ry")),
}))
const reduced = matchMedia("(prefers-reduced-motion: reduce)")
let timer: number | undefined
let frame: number | undefined
let blinks = 0

// Ramp into a pose, hold briefly, then ease back to rest.
function pulse(t: number, start: number, peak: number, release: number, end: number) {
  const x = Math.max(0, Math.min(1, (t - start) / (peak - start), (end - t) / (end - release)))
  return x * x * (3 - 2 * x)
}

const duration = { blink: 195, tilt: 1450, poke: 610 }
type Gesture = keyof typeof duration

function pose(gesture: Gesture, t: number) {
  const blink = pulse(t, 0, 65, 103, duration.blink)
  for (const { eye, radius } of eyes) eye.setAttribute("ry", String(radius * (1 - .84 * blink)))

  // The head is round. Pivot the face around its center while the feet stay planted.
  if (gesture === "tilt") {
    const look = pulse(t, 35, 430, 890, duration.tilt)
    head.setAttribute("transform", `rotate(${-11 * look} 550 575)`)
  } else if (gesture === "poke") {
    const jump = pulse(t, 85, 235, 235, 420)
    const dip = pulse(t, 0, 75, 75, 150) + .6 * pulse(t, 370, 440, 440, duration.poke)
    const stretch = .035 * jump - .085 * dip
    duck.setAttribute("transform", `translate(675 ${1030 - 92 * jump}) scale(${1 - stretch / 2} ${1 + stretch}) translate(-675 -1030)`)
    head.setAttribute("transform", `rotate(${12 * jump - 5 * dip} 550 575)`)
    wing.setAttribute("transform", `rotate(${-23 * jump} 758 743)`)
    ticks.setAttribute("transform", `translate(${-28 * jump} ${-44 * jump})`)
  }
}

function active() {
  return !welcome.hidden && !document.hidden && !reduced.matches
}

function schedule() {
  if (!active()) return
  timer = window.setTimeout(() => {
    const tilt = ++blinks >= 3
    if (tilt) blinks = 0
    play(tilt ? "tilt" : "blink")
  }, 3000 + Math.random() * 3500)
}

function stop() {
  clearTimeout(timer)
  if (frame !== undefined) {
    cancelAnimationFrame(frame)
    frame = undefined
    pose("poke", 0)
  }
}

function play(gesture: Gesture) {
  stop()
  if (!active()) return
  const start = performance.now()
  function step(now: number) {
    const elapsed = now - start
    pose(gesture, elapsed)
    if (elapsed < duration[gesture]) frame = requestAnimationFrame(step)
    else {
      frame = undefined
      schedule()
    }
  }
  frame = requestAnimationFrame(step)
}

function sync() {
  stop()
  schedule()
}

export function setWelcomeHidden(hidden: boolean) {
  if (welcome.hidden !== hidden) {
    welcome.hidden = hidden
    sync()
  }
}

button.onmousedown = event => event.preventDefault()
button.onclick = () => play("poke")
document.addEventListener("visibilitychange", sync)
reduced.addEventListener("change", sync)
schedule()
