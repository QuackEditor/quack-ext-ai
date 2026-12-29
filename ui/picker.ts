import { icon } from "./icons"
import { post } from "./bridge"
import { supports, type Model, type State } from "../src/shared"

const element = (id: string) => document.getElementById(id)!
const picker = element("picker")
const toggle = element("settings") as HTMLButtonElement
const options = element("options")
const choose = element("choose")
const models = element("models")
const choices = element("choices")
const range = element("range") as HTMLInputElement
const star = element("star") as HTMLButtonElement
const pairs = element("pairs")
let current: Model
let currentEffort = ""

function showModels(open: boolean) {
  element("favorites").hidden = open || !pairs.childElementCount
  element("summary").hidden = open
  models.hidden = !open
  if (open) {
    models.scrollTop = 0
    models.querySelector<HTMLButtonElement>("button:not([hidden])")?.focus({ preventScroll: true })
  }
  choose.setAttribute("aria-expanded", String(open))
  range.hidden = open || current.efforts.length < 2
}

function show(open: boolean) {
  options.hidden = !open
  toggle.setAttribute("aria-expanded", String(open))
  showModels(false)
}

function modelName(model: Model) {
  return model.name.replace(/^(GPT-[\d.]+)-/, "$1 ")
}

function effortName(effort: string) {
  return effort === "xhigh" ? "Extra high" : effort.charAt(0).toUpperCase() + effort.slice(1)
}

function display(model: Model, effort: string) {
  current = model
  currentEffort = effort
  const label = effortName(effort)
  let saved = false
  for (const button of pairs.querySelectorAll("button")) {
    const active = button.value === model.id && button.dataset.effort === effort
    button.setAttribute("aria-pressed", String(active))
    if (active) saved = true
  }
  star.setAttribute("aria-pressed", String(saved))
  star.title = saved ? "Remove from favorites" : "Add to favorites"
  const name = modelName(model)
  element("model").textContent = element("name").textContent = name
  element("level").textContent = element("effort").textContent = label
  toggle.title = (name + " " + label).trim()
  const max = Math.max(1, model.efforts.length - 1)
  const index = Math.max(0, model.efforts.indexOf(effort))
  range.max = String(max)
  range.value = String(index)
  range.setAttribute("aria-valuetext", label)
  range.style.setProperty("--fraction", String(index / max))
  range.style.setProperty("--ticks", model.efforts.map((_, i) =>
    `radial-gradient(circle at calc(.5rem + (100% - 1rem) * ${i / max}) center, var(--surface) .09rem, transparent .16rem)`
  ).join(","))
  element("reset").hidden = model.efforts.length < 2
  for (const button of choices.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.value === model.id))
  }
}

function select(model: Model, effort: string) {
  display(model, effort)
  showModels(false)
  post({ type: "choose", model: model.id, effort })
}

star.onclick = () => post({ type: "favorite", model: current.id, effort: currentEffort })
toggle.onclick = () => show(!!options.hidden)
choose.onclick = () => showModels(!!models.hidden)
element("reset").onclick = () => select(current, current.defaultEffort)
range.oninput = () => display(current, current.efforts[range.valueAsNumber]!)
range.onchange = () => select(current, current.efforts[range.valueAsNumber]!)
function dismiss(event: Event) {
  if (!options.hidden && !picker.contains(event.target as Node)) show(false)
}
document.addEventListener("pointerdown", dismiss)
document.addEventListener("focusin", dismiss)
picker.onkeydown = event => {
  if (event.key === "Escape") {
    if (!models.hidden) {
      showModels(false)
      choose.focus()
    } else {
      show(false)
      toggle.focus()
    }
  }
}

export function updatePicker(s: State) {
  picker.hidden = !s.models.length
  if (picker.hidden) {
    options.hidden = true
    return
  }
  toggle.disabled = s.status === "offline" || s.status === "connecting"
  const selected = s.models.find(m => m.id === s.model)
  const recommended = s.models.find(m => m.isDefault) || s.models[0]!
  element("default").onclick = () => {
    select(recommended, recommended.defaultEffort)
    choose.focus()
  }
  star.disabled = !selected
  pairs.replaceChildren()
  for (const pair of s.favorites) {
    const model = s.models.find(m => m.id === pair.model)
    if (!model || !supports(model, pair.effort)) continue
    const button = document.createElement("button")
    button.type = "button"
    button.value = model.id
    button.dataset.effort = pair.effort
    const level = document.createElement("span")
    level.textContent = effortName(pair.effort)
    button.append(modelName(model), level)
    button.onclick = () => {
      select(model, pair.effort)
      show(false)
      element("prompt").focus()
    }
    pairs.append(button)
  }
  choices.replaceChildren()
  for (const model of s.models) {
    const button = document.createElement("button")
    button.type = "button"
    button.value = model.id
    button.append(modelName(model), icon("check"))
    button.onclick = () => {
      if (current.id !== model.id) select(model, model.defaultEffort)
      else showModels(false)
      choose.focus()
    }
    choices.append(button)
  }
  display(selected || { id: s.model, name: s.model, efforts: [], defaultEffort: "" }, s.effort)
  if (toggle.disabled) show(false)
  else if (models.hidden) showModels(false)
}
