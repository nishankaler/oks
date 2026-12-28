import { BrandIcon } from './app-icon'
import openai from '../assets/models/openai.svg'
import codex from '../assets/models/codex.svg'
import claude from '../assets/models/claude.svg'
import gemini from '../assets/models/gemini.svg'
import gemma from '../assets/models/gemma.svg'
import grok from '../assets/models/grok.svg'
import deepseek from '../assets/models/deepseek.svg'
import qwen from '../assets/models/qwen.svg'
import meta from '../assets/models/meta.svg'
import mistral from '../assets/models/mistral.svg'
import cohere from '../assets/models/cohere.svg'
import kimi from '../assets/models/kimi.svg'
import minimax from '../assets/models/minimax.svg'
import zai from '../assets/models/zai.svg'
import perplexity from '../assets/models/perplexity.svg'
import nvidia from '../assets/models/nvidia.svg'
import microsoft from '../assets/models/microsoft.svg'
import mimo from '../assets/models/xiaomimimo.svg'
import doubao from '../assets/models/doubao.svg'
import nova from '../assets/models/nova.svg'
import ibm from '../assets/models/ibm.svg'
import stepfun from '../assets/models/stepfun.svg'
import ollama from '../assets/models/ollama.svg'
import openrouter from '../assets/models/openrouter.svg'

const logos = {
  openai,
  gpt: openai,
  chatgpt: openai,
  codex,
  claude,
  anthropic: claude,
  sonnet: claude,
  opus: claude,
  haiku: claude,
  gemini,
  gemma,
  grok,
  deepseek,
  qwen,
  qwq: qwen,
  llama: meta,
  codellama: meta,
  meta,
  mistral,
  mistralai: mistral,
  mixtral: mistral,
  codestral: mistral,
  devstral: mistral,
  ministral: mistral,
  pixtral: mistral,
  magistral: mistral,
  cohere,
  command: cohere,
  kimi,
  moonshot: kimi,
  moonshotai: kimi,
  minimax,
  zai,
  glm: zai,
  chatglm: zai,
  zhipu: zai,
  perplexity,
  sonar: perplexity,
  nvidia,
  nemotron: nvidia,
  microsoft,
  phi: microsoft,
  mimo,
  doubao,
  nova,
  granite: ibm,
  stepfun,
  ollama,
  openrouter,
}

// Model IDs can include a host namespace, version, and quantization tag.
// Prefer the model family over the host, e.g. ollama/llama3.2:latest.
function modelLogo(model) {
  for (const part of model.toLowerCase().split(/[/:]/).reverse()) {
    const tokens = part.match(/[a-z]+/g) || []
    if (tokens.includes('codex')) return codex
    if (/^o\d+\b/.test(part)) return openai
    for (const token of tokens) {
      if (Object.hasOwn(logos, token)) return logos[token]
    }
  }
}

export function ModelIcon({ model }) {
  return <BrandIcon logo={modelLogo(model)} name={model} />
}
