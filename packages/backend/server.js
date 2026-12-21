const express = require('express');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

// Load environment variables
const envPath = process.env.ENV_FILE_PATH || path.join(__dirname, '.env');
dotenv.config({ path: envPath });

const app = express();
const PORT = process.env.PORT || 3000;
const ANKI_CONNECT_URL = process.env.ANKI_CONNECT_URL || 'http://127.0.0.1:8765';

// Request Logger Middleware
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// Reject requests whose Host header is not this machine (protects against DNS rebinding,
// where a malicious site resolves its own domain to 127.0.0.1 to reach this server)
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
app.use((req, res, next) => {
  if (!ALLOWED_HOSTS.has(req.headers.host)) {
    return res.status(403).json({ error: 'Forbidden host' });
  }
  next();
});

app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend/public')));

const http = require('http');

// Helper to call AnkiConnect
async function callAnkiConnect(action, params = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ action, version: 6, params });
    const urlObj = new URL(ANKI_CONNECT_URL);
    
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (data.error) {
            reject(new Error(data.error));
          } else {
            resolve(data.result);
          }
        } catch (e) {
          reject(new Error('Invalid JSON response from AnkiConnect'));
        }
      });
    });

    req.on('error', (error) => {
      console.error(`AnkiConnect Error (${action}):`, error.message);
      reject(new Error(`AnkiConnect connection failed. Please ensure Anki is running and AnkiConnect is installed. (Detail: ${error.message})`));
    });

    req.write(payload);
    req.end();
  });
}

// 1. Get configuration status
app.get('/api/config', (req, res) => {
  res.json({
    geminiConfigured: !!process.env.GEMINI_API_KEY,
    ankiConnectUrl: ANKI_CONNECT_URL,
  });
});

// 2. Set Gemini API Key (writes to .env file)
app.post('/api/config', (req, res) => {
  const { geminiApiKey } = req.body;
  if (typeof geminiApiKey !== 'string' || !geminiApiKey || geminiApiKey.trim() === '') {
    return res.status(400).json({ error: 'API key is required and must be a string' });
  }

  // Strip any newlines to prevent environment variable injection
  const sanitizedKey = geminiApiKey.replace(/\r?\n|\r/g, '');

  try {
    let envContent = '';

    if (fs.existsSync(envPath)) {
      envContent = fs.readFileSync(envPath, 'utf8');
    }

    // Replace or append GEMINI_API_KEY
    if (envContent.includes('GEMINI_API_KEY=')) {
      // Use a replacer function so "$" sequences in the key are not treated as patterns
      envContent = envContent.replace(/GEMINI_API_KEY=.*/, () => `GEMINI_API_KEY=${sanitizedKey}`);
    } else {
      envContent += `\nGEMINI_API_KEY=${sanitizedKey}\n`;
    }

    // Ensure PORT and ANKI_CONNECT_URL are set if not present
    if (!envContent.includes('PORT=')) {
      envContent += `PORT=${PORT}\n`;
    }
    if (!envContent.includes('ANKI_CONNECT_URL=')) {
      envContent += `ANKI_CONNECT_URL=${ANKI_CONNECT_URL}\n`;
    }

    fs.writeFileSync(envPath, envContent.trim() + '\n', 'utf8');
    process.env.GEMINI_API_KEY = sanitizedKey;

    res.json({ success: true, message: 'Gemini API Key saved successfully' });
  } catch (error) {
    console.error('Error saving configuration:', error);
    res.status(500).json({ error: 'Failed to write configuration file' });
  }
});

// 3. Get Anki Connection Status & Decks
app.get('/api/anki/status', async (req, res) => {
  try {
    // Attempt to fetch decks as a connectivity check
    const decks = await callAnkiConnect('deckNames');
    res.json({ connected: true, decks });
  } catch (error) {
    res.json({ connected: false, error: error.message });
  }
});

// 4. Create Anki Deck
app.post('/api/anki/create-deck', async (req, res) => {
  const { deckName } = req.body;
  if (typeof deckName !== 'string' || !deckName) {
    return res.status(400).json({ error: 'Deck name is required and must be a string' });
  }
  try {
    const result = await callAnkiConnect('createDeck', { deck: deckName });
    res.json({ success: true, result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 5. Generate Vocabulary Details with Gemini
// Available models (see https://ai.google.dev/gemini-api/docs/models)
const VALID_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
// Model IDs used by older app versions that are deprecated on the Gemini API
const LEGACY_MODEL_MAP = {
  'gemini-3.1-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-3.5-flash': 'gemini-3.8-flash',
};

app.post('/api/generate', async (req, res) => {
  const { word, sourceLang = 'English', targetLang = 'Japanese', model = DEFAULT_MODEL, customFieldsList = [] } = req.body;
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(400).json({ error: 'Gemini API Key is not configured.' });
  }
  if (typeof word !== 'string' || !word || word.trim() === '') {
    return res.status(400).json({ error: 'Word is required and must be a string.' });
  }
  if (!Array.isArray(customFieldsList) || !customFieldsList.every(f => typeof f === 'string')) {
    return res.status(400).json({ error: 'customFieldsList must be an array of strings.' });
  }

  // Ensure model is valid (prevent injection). Retired model IDs are mapped to their replacements.
  const requestedModel = LEGACY_MODEL_MAP[model] || model;
  const selectedModel = VALID_MODELS.includes(requestedModel) ? requestedModel : DEFAULT_MODEL;

  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${selectedModel}:generateContent`;

  // "Auto-detect" is a UI value, not a language name: describe it for the prompt
  const promptSourceLang = sourceLang === 'Auto-detect' ? 'its original language (detect it automatically)' : sourceLang;

  let prompt = `Analyze the vocabulary word, phrase, or idiom: "${word.trim()}" in ${promptSourceLang}.
You must return the dictionary base form (原型) of the expression in ${promptSourceLang} (if it's an idiom or phrasal verb, return its standard base form, e.g., 'kick the bucket', 'look forward to'), its part of speech (品詞) in ${promptSourceLang} (e.g., Idiom, Phrasal Verb, Noun, Verb, etc.), its pronunciation (発音記号) in IPA format, its meaning in ${targetLang}, the core image/essence (コアイメージ) of the expression in ${targetLang} (keep it concise and clear), the etymology/word origin (語源) of the expression in ${targetLang} (explain prefixes, roots, or origin briefly. If it is a compound word (合成語), explicitly state so and briefly explain its parts. If not applicable or unknown, explicitly state "不明" (Unknown) and provide a very brief explanation. Do not output a single character or empty parentheses), and a helpful example sentence in ${promptSourceLang} with its translation in ${targetLang}. If the expression has conjugations, declensions, or plural forms, provide an HTML table showing them.`;

  const properties = {
    baseForm: {
      type: "STRING",
      description: `The dictionary base form (原型) of the expression in ${promptSourceLang}. If it is an idiom or phrase, return its base form. Use standard capitalization rules of ${promptSourceLang} (e.g. in German, nouns MUST start with a capital letter like 'Haus', verbs lowercase like 'gehen'; in other languages like English, lowercase). Do NOT include the article in this field.`
    },
    partOfSpeech: {
      type: "STRING",
      description: `The part of speech (品詞) of the word in ${promptSourceLang} (e.g., if ${promptSourceLang} is German, use Substantiv, Verb, etc.).`
    },
    pronunciation: {
      type: "STRING",
      description: `The standard IPA pronunciation (発音記号) of the word in ${promptSourceLang}.`
    },
    gender: {
      type: "STRING",
      description: "The grammatical gender of the word if applicable ('masculine', 'feminine', 'neuter', or 'none')."
    },
    article: {
      type: "STRING",
      description: `The default singular definite article commonly learned with this word in ${promptSourceLang} (e.g., 'der', 'die', 'das' for German; 'le', 'la' for French; 'el', 'la' for Spanish). Leave empty if not applicable or not a noun.`
    },
    meaning: {
      type: "STRING",
      description: `Concise meaning(s) (意味) of the word in ${targetLang}.`
    },
    coreImage: {
      type: "STRING",
      description: `The core image (コアイメージ), essential nuance, or visual/mental image of the word in ${targetLang}. Keep it concise and clear.`
    },
    etymology: {
      type: "STRING",
      description: `Brief etymology (語源) or word origin of the word in ${targetLang}. Explain prefix, roots, or origin concisely. If it is a compound word, state so. If not applicable or unknown, explicitly state "不明" and provide a brief explanation. Do NOT return just a single character, parenthesis, or symbol.`
    },
    inflectionTable: {
      type: "STRING",
      description: `If the word has conjugations, declensions, or plural forms, provide a simple HTML table showing them. Otherwise return an empty string.`
    },
    exampleSentence: {
      type: "OBJECT",
      properties: {
        original: {
          type: "STRING",
          description: `A natural example sentence in the source language (${promptSourceLang}) demonstrating the word's usage.`
        },
        translation: {
          type: "STRING",
          description: `Translation of the example sentence in the target language (${targetLang}).`
        }
      },
      required: ["original", "translation"]
    }
  };

  const required = ["baseForm", "partOfSpeech", "pronunciation", "gender", "article", "meaning", "coreImage", "etymology", "inflectionTable", "exampleSentence"];

  if (customFieldsList && customFieldsList.length > 0) {
    prompt += `\nAdditionally, please extract and provide values for the following custom fields: ${customFieldsList.join(", ")}. IMPORTANT: If a field is not applicable to the word (e.g., past tense for a noun), you MUST return an empty string ("") as the value.`;
    properties.customFields = {
      type: "ARRAY",
      description: "Array of requested custom field values.",
      items: {
        type: "OBJECT",
        properties: {
          fieldName: { type: "STRING", description: "Name of the requested custom field" },
          value: { type: "STRING", description: `The value for the requested custom field in ${promptSourceLang} or ${targetLang} as appropriate. Leave as empty string "" if not applicable.` }
        },
        required: ["fieldName", "value"]
      }
    };
    required.push("customFields");
  }

  const payload = {
    contents: [
      {
        parts: [
          { text: prompt }
        ]
      }
    ],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties,
        required
      }
    }
  };

  try {
    const response = await fetch(geminiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errText = await response.text();
      let detail = errText;
      try {
        const errJson = JSON.parse(errText);
        if (errJson.error && errJson.error.message) detail = errJson.error.message;
      } catch (e) { /* not JSON: keep raw text */ }
      throw new Error(`Gemini API returned HTTP ${response.status}: ${detail}`);
    }

    const data = await response.json();
    const candidate = data.candidates && data.candidates[0];
    if (!candidate) {
      const blockReason = data.promptFeedback && data.promptFeedback.blockReason;
      throw new Error(blockReason ? `Gemini blocked the request (${blockReason})` : 'Invalid response structure from Gemini API');
    }

    // Skip thought parts and join every text part
    const parts = (candidate.content && candidate.content.parts) || [];
    const textResponse = parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('');
    if (!textResponse) {
      throw new Error(`Gemini returned no content (finishReason: ${candidate.finishReason || 'unknown'})`);
    }

    let parsedData;
    try {
      parsedData = JSON.parse(textResponse);
    } catch (e) {
      throw new Error(`Failed to parse Gemini response as JSON (finishReason: ${candidate.finishReason || 'unknown'})`);
    }

    res.json(parsedData);
  } catch (error) {
    console.error('Gemini API Error:', error.message);
    res.status(500).json({ error: `Failed to generate word details. ${error.message}` });
  }
});

// 6. Add Note to Anki
app.post('/api/anki/add', async (req, res) => {
  const { deckName, modelName, fields, tags } = req.body;

  if (!deckName) {
    return res.status(400).json({ error: 'Deck name is required.' });
  }
  if (!fields || !fields.Front || !fields.Back) {
    return res.status(400).json({ error: 'Both Front and Back fields are required.' });
  }

  const noteParams = {
    note: {
      deckName,
      modelName: modelName || 'Basic',
      fields,
      options: {
        allowDuplicate: false,
      },
      tags: tags || ['SuguAnki']
    }
  };

  try {
    const result = await callAnkiConnect('addNote', noteParams);
    res.json({ success: true, noteId: result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 7. Generic AnkiConnect Proxy
app.post('/api/anki/proxy', async (req, res) => {
  const { action, params } = req.body;
  if (!action) {
    return res.status(400).json({ error: 'Action is required.' });
  }
  try {
    const result = await callAnkiConnect(action, params);
    res.json({ result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Start the server
const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`Server is running at http://127.0.0.1:${PORT}`);
  // Notify the Electron parent process (if any) that the server is ready
  if (process.send) process.send({ type: 'ready', port: Number(PORT) });
});

server.on('error', (err) => {
  console.error('Failed to start server:', err.message);
  if (process.send) process.send({ type: 'error', code: err.code, message: err.message });
  process.exit(1);
});
