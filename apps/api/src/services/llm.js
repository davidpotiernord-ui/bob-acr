const MISTRAL_API_URL = "https://api.mistral.ai/v1";
const EMBED_TIMEOUT_MS = Number(process.env.MISTRAL_EMBED_TIMEOUT_MS) || 15000;
const CHAT_TIMEOUT_MS = Number(process.env.MISTRAL_CHAT_TIMEOUT_MS) || 30000;

function getApiKey() {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) {
    throw new Error("MISTRAL_API_KEY is not configured");
  }
  return key;
}

function estimateMistralCostEur({ model = "mistral-small-latest", promptTokens = 0, completionTokens = 0, embedTokens = 0 }) {
  // Grille indicative Mistral AI convertie en EUR (taux ~0.92)
  const ratesPer1M = {
    "mistral-small-latest": { in: 0.092, out: 0.276 },
    "mistral-medium-latest": { in: 0.368, out: 1.104 },
    "mistral-large-latest": { in: 1.84, out: 5.52 },
  };
  const rate = ratesPer1M[model] || ratesPer1M["mistral-small-latest"];
  const embedRate = 0.0092; // mistral-embed (~0.01 USD / 1M tokens)
  const totalEur =
    ((Number(promptTokens) + Number(embedTokens)) / 1_000_000) * rate.in +
    (Number(completionTokens) / 1_000_000) * rate.out +
    (Number(embedTokens) / 1_000_000) * embedRate;
  return Number(totalEur.toFixed(6));
}

async function embedText(input, model = "mistral-embed") {
  const apiKey = getApiKey();
  const response = await fetch(`${MISTRAL_API_URL}/embeddings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model, input }),
    signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Mistral embeddings error (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  const vector = data.data[0].embedding;
  // Attache les métadonnées d'usage sans casser le retour tableau (Array)
  Object.defineProperty(vector, "usage", {
    value: {
      model,
      prompt_tokens: data.usage?.prompt_tokens || 0,
      total_tokens: data.usage?.total_tokens || 0,
    },
    enumerable: false,
  });
  return vector;
}

async function generateAnswer({
  systemPrompt,
  userPrompt,
  model = "mistral-small-latest",
  temperature = 0.2,
  maxTokens = 900,
}) {
  const apiKey = getApiKey();
  const response = await fetch(`${MISTRAL_API_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: maxTokens,
      messages: [
        ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
        { role: "user", content: userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Mistral chat error (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  const content = data.choices[0].message.content || "";
  // Retourne un objet String avec .usage attaché (100% compatible string)
  const boxed = new String(content);
  Object.defineProperty(boxed, "usage", {
    value: {
      model: data.model || model,
      prompt_tokens: data.usage?.prompt_tokens || 0,
      completion_tokens: data.usage?.completion_tokens || 0,
      total_tokens: data.usage?.total_tokens || 0,
    },
    enumerable: false,
  });
  return boxed;
}

module.exports = {
  embedText,
  generateAnswer,
  estimateMistralCostEur,
};
