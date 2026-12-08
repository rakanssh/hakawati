import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiPreset, type LLMModel, ResponseMode } from "@/types";
import { useSettingsStore } from "@/store/useSettingsStore";
import {
  getRoleModels,
  sendRoleChat,
  synthesizeNarration,
  transcribeSpeech,
} from ".";

const { fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
}));

vi.mock("@lingui/core/macro", () => ({
  msg: (value: TemplateStringsArray | string) =>
    typeof value === "string" ? value : value.join(""),
}));

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: fetchMock,
}));

const narratorModel: LLMModel = {
  id: "narrator-model",
  name: "Narrator Model",
};

const utilityModel: LLMModel = {
  id: "utility-model",
  name: "Utility Model",
};

const speechToTextModel: LLMModel = {
  id: "whisper-model",
  name: "Whisper Model",
};

const textToSpeechModel: LLMModel = {
  id: "tts-model",
  name: "TTS Model",
};

function responseJson(json: unknown) {
  return {
    ok: true,
    body: null,
    json: async () => json,
    text: async () => JSON.stringify(json),
  };
}

function responseAudio(audio = "audio") {
  return {
    ok: true,
    body: null,
    headers: new Headers({ "content-type": "audio/mpeg" }),
    json: async () => ({}),
    text: async () => audio,
    arrayBuffer: async () => new TextEncoder().encode(audio).buffer,
  };
}

function responseError(status: number, json: unknown) {
  return {
    ok: false,
    status,
    statusText: "Bad Request",
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => json,
    text: async () => JSON.stringify(json),
  };
}

// The services read each role's resolved settings, so tests set those directly.
function createDefaultModelRoles() {
  return { ...useSettingsStore.getInitialState().modelRoles };
}

function setConfiguredRoles() {
  const modelRoles = createDefaultModelRoles();
  modelRoles.narrator = {
    ...modelRoles.narrator,
    baseUrl: "https://narrator.example/v1",
    apiKey: "narrator-key",
    model: narratorModel,
  };
  modelRoles.utility = {
    ...modelRoles.utility,
    baseUrl: "https://utility.example/v1",
    apiKey: "utility-key",
    model: utilityModel,
  };
  modelRoles.speechToText = {
    ...modelRoles.speechToText,
    baseUrl: "https://speech.example/v1",
    apiKey: "speech-key",
    model: speechToTextModel,
  };
  modelRoles.textToSpeech = {
    ...modelRoles.textToSpeech,
    baseUrl: "https://tts.example/v1",
    apiKey: "tts-key",
    model: textToSpeechModel,
    voice: "narrator-voice",
  };
  useSettingsStore.setState({ modelRoles });
}

describe("role-aware LLM service", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    setConfiguredRoles();
  });

  it("applies separate role thinking levels and preserves the requested output budget", async () => {
    const modelRoles = useSettingsStore.getState().modelRoles;
    useSettingsStore.setState({
      modelRoles: {
        ...modelRoles,
        narrator: {
          ...modelRoles.narrator,
          reasoningEffort: "high",
          model: {
            ...narratorModel,
            reasoning: { supportedEfforts: ["low", "high"] },
          },
        },
        utility: {
          ...modelRoles.utility,
          reasoningEffort: "low",
          model: {
            ...utilityModel,
            reasoning: { supportedEfforts: ["low", "high"] },
          },
        },
      },
    });
    fetchMock.mockResolvedValue(
      responseJson({ choices: [{ message: { content: "done" } }] }),
    );
    for (const role of ["narrator", "utility"] as const) {
      await sendRoleChat(role, {
        model: role === "narrator" ? narratorModel.id : utilityModel.id,
        messages: [{ role: "user", content: "Continue" }],
        max_tokens: 2048,
        responseMode: ResponseMode.FREE_FORM,
      });
    }
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      reasoning_effort: "high",
      max_tokens: 2048,
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      reasoning_effort: "low",
      max_tokens: 2048,
    });
  });

  it("maps an OpenRouter role's choice and excludes unsupported routes", async () => {
    const modelRoles = useSettingsStore.getState().modelRoles;
    useSettingsStore.setState({
      modelRoles: {
        ...modelRoles,
        narrator: {
          ...modelRoles.narrator,
          activePreset: ApiPreset.OPENROUTER,
          baseUrl: "https://openrouter.ai/api/v1",
          reasoningEffort: "high",
          model: {
            ...narratorModel,
            reasoning: { supportedEfforts: ["high"] },
          },
        },
      },
    });
    fetchMock.mockResolvedValue(
      responseJson({ choices: [{ message: { content: "done" } }] }),
    );
    await sendRoleChat("narrator", {
      model: narratorModel.id,
      messages: [],
      responseMode: ResponseMode.FREE_FORM,
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.reasoning).toEqual({ effort: "high" });
    expect(body.provider).toEqual({ require_parameters: true });
    expect(body).not.toHaveProperty("reasoning_effort");
  });

  it("omits the override for Model default even when the model has an advertised default", async () => {
    const modelRoles = useSettingsStore.getState().modelRoles;
    useSettingsStore.setState({
      modelRoles: {
        ...modelRoles,
        narrator: {
          ...modelRoles.narrator,
          model: {
            ...narratorModel,
            reasoning: { supportedEfforts: ["high"], defaultEffort: "high" },
          },
        },
      },
    });
    fetchMock.mockResolvedValue(
      responseJson({ choices: [{ message: { content: "done" } }] }),
    );
    await sendRoleChat("narrator", {
      model: narratorModel.id,
      messages: [],
      responseMode: ResponseMode.FREE_FORM,
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty(
      "reasoning_effort",
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty(
      "reasoning",
    );
  });

  it("rejects stale or unsupported effort before sending instead of silently downgrading", async () => {
    await expect(
      sendRoleChat("narrator", {
        model: narratorModel.id,
        messages: [],
        reasoningEffort: "high",
        responseMode: ResponseMode.FREE_FORM,
      }),
    ).rejects.toThrow("thinking level is unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not transfer a selected model's effort to a different request model", async () => {
    const modelRoles = useSettingsStore.getState().modelRoles;
    useSettingsStore.setState({
      modelRoles: {
        ...modelRoles,
        narrator: {
          ...modelRoles.narrator,
          reasoningEffort: "high",
          model: {
            ...narratorModel,
            reasoning: { supportedEfforts: ["high"] },
          },
        },
      },
    });
    await expect(
      sendRoleChat("narrator", {
        model: "different-model",
        messages: [],
        responseMode: ResponseMode.FREE_FORM,
      }),
    ).rejects.toThrow("thinking level is unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends narrator chat requests to the narrator endpoint", async () => {
    fetchMock.mockResolvedValue(
      responseJson({
        choices: [{ message: { content: "narrated" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );

    await sendRoleChat("narrator", {
      model: narratorModel.id,
      messages: [{ role: "user", content: "Hello" }],
      responseMode: ResponseMode.FREE_FORM,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://narrator.example/v1/chat/completions",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer narrator-key",
        }),
      }),
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      model: "narrator-model",
    });
  });

  it("repairs common mojibake in non-streamed chat text", async () => {
    fetchMock.mockResolvedValue(
      responseJson({
        choices: [
          {
            message: {
              content: "The door opensâslowly.",
              reasoning: "Thinkâ¦ carefully.",
            },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );

    const response = await sendRoleChat("narrator", {
      model: narratorModel.id,
      messages: [{ role: "user", content: "Hello" }],
      responseMode: ResponseMode.FREE_FORM,
    });

    expect(response.content).toBe("The door opens—slowly.");
    expect(response.thinking).toBe("Think… carefully.");
  });

  it("fetches utility models from the utility endpoint", async () => {
    fetchMock.mockResolvedValue(
      responseJson({
        data: [{ id: "utility-a", name: "Utility A" }],
      }),
    );

    const models = await getRoleModels("utility");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://utility.example/v1/models",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: "Bearer utility-key",
        }),
      }),
    );
    expect(models[0]).toMatchObject({ id: "utility-a", name: "Utility A" });
  });

  it("does not log the bearer key when fetching models fails", async () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      fetchMock.mockResolvedValue(
        responseError(401, { error: "Unauthorized" }),
      );
      await expect(getRoleModels("utility")).rejects.toThrow("Unauthorized");
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("utility-key");
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(
        "Authorization",
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("fetches OpenRouter speech-to-text models with the transcription modality filter", async () => {
    const modelRoles = createDefaultModelRoles();
    modelRoles.speechToText = {
      ...modelRoles.speechToText,
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "openrouter-key",
      model: speechToTextModel,
    };
    useSettingsStore.setState({ modelRoles });
    fetchMock.mockResolvedValue(
      responseJson({
        data: [{ id: "openai/whisper-1", name: "OpenAI: Whisper" }],
      }),
    );

    const models = await getRoleModels("speechToText");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/models?output_modalities=transcription",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: "Bearer openrouter-key",
        }),
      }),
    );
    expect(models[0]).toMatchObject({
      id: "openai/whisper-1",
      name: "OpenAI: Whisper",
    });
  });

  it("fetches OpenRouter text-to-speech models with the speech modality filter", async () => {
    const modelRoles = createDefaultModelRoles();
    modelRoles.textToSpeech = {
      ...modelRoles.textToSpeech,
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "openrouter-key",
      model: textToSpeechModel,
    };
    useSettingsStore.setState({ modelRoles });
    fetchMock.mockResolvedValue(
      responseJson({
        data: [
          {
            id: "google/gemini-3.1-flash-tts-preview",
            name: "Google: Gemini TTS",
            supported_voices: ["Kore", "Puck"],
          },
        ],
      }),
    );

    const models = await getRoleModels("textToSpeech");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/models?output_modalities=speech",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: "Bearer openrouter-key",
        }),
      }),
    );
    expect(models[0]).toMatchObject({
      id: "google/gemini-3.1-flash-tts-preview",
      name: "Google: Gemini TTS",
      supportedVoices: ["Kore", "Puck"],
    });
  });

  it("accepts camel-case supported voices from compatible model metadata", async () => {
    fetchMock.mockResolvedValue(
      responseJson({
        data: [
          {
            id: "tts-compatible",
            name: "TTS Compatible",
            supportedVoices: ["Kore", "Puck"],
          },
        ],
      }),
    );

    const models = await getRoleModels("textToSpeech");

    expect(models[0]).toMatchObject({
      id: "tts-compatible",
      supportedVoices: ["Kore", "Puck"],
    });
  });

  it("rejects utility generation when the utility role is missing", async () => {
    const modelRoles = createDefaultModelRoles();
    modelRoles.narrator = {
      ...modelRoles.narrator,
      baseUrl: "https://narrator.example/v1",
      apiKey: "narrator-key",
      model: narratorModel,
    };
    useSettingsStore.setState({ modelRoles });

    await expect(
      sendRoleChat("utility", {
        model: utilityModel.id,
        messages: [{ role: "user", content: "make a desert mystery" }],
        responseMode: ResponseMode.FREE_FORM,
      }),
    ).rejects.toThrow(/utility API URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends transcription requests to the speech-to-text endpoint", async () => {
    fetchMock.mockResolvedValue(responseJson({ text: "open the door" }));

    const result = await transcribeSpeech(
      new Blob(["audio"], { type: "audio/webm" }),
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://speech.example/v1/audio/transcriptions",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer speech-key",
        }),
      }),
    );

    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect(body.get("model")).toBe("whisper-model");
    expect(body.get("response_format")).toBe("json");
    expect(body.get("file")).toBeInstanceOf(Blob);
    expect(result.text).toBe("open the door");
  });

  it("sends OpenRouter transcription requests as base64 JSON", async () => {
    const modelRoles = createDefaultModelRoles();
    modelRoles.speechToText = {
      ...modelRoles.speechToText,
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "openrouter-key",
      model: { id: "openai/whisper-large-v3", name: "Whisper Large V3" },
    };
    useSettingsStore.setState({ modelRoles });
    fetchMock.mockResolvedValue(responseJson({ text: "speak friend" }));

    const result = await transcribeSpeech(
      new Blob(["audio"], { type: "audio/webm;codecs=opus" }),
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/audio/transcriptions",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer openrouter-key",
          "Content-Type": "application/json",
        }),
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({
      model: "openai/whisper-large-v3",
      input_audio: {
        data: "YXVkaW8=",
        format: "webm",
      },
    });
    expect(result.text).toBe("speak friend");
  });

  it("rejects transcription when the speech-to-text role is missing", async () => {
    const modelRoles = createDefaultModelRoles();
    modelRoles.narrator = {
      ...modelRoles.narrator,
      baseUrl: "https://narrator.example/v1",
      apiKey: "narrator-key",
      model: narratorModel,
    };
    useSettingsStore.setState({ modelRoles });

    await expect(
      transcribeSpeech(new Blob(["audio"], { type: "audio/webm" })),
    ).rejects.toThrow(/speechToText API URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects empty transcription responses", async () => {
    fetchMock.mockResolvedValue(responseJson({ text: "   " }));

    await expect(
      transcribeSpeech(new Blob(["audio"], { type: "audio/webm" })),
    ).rejects.toThrow(/no text/i);
  });

  it("sends speech synthesis requests to the text-to-speech endpoint", async () => {
    fetchMock.mockResolvedValue(responseAudio("spoken"));

    const result = await synthesizeNarration("The door opens.");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://tts.example/v1/audio/speech",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer tts-key",
          "Content-Type": "application/json",
        }),
      }),
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      model: "tts-model",
      input: "The door opens.",
      voice: "narrator-voice",
      response_format: "mp3",
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toBeInstanceOf(Blob);
    expect(result[0].type).toBe("audio/mpeg");
  });

  it("sends narration over the speech input limit as ordered parts", async () => {
    const paragraphs = ["first", "middle", "last"].map((word) =>
      `The ${word} paragraph goes on. `.repeat(100).trim(),
    );
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) =>
      responseAudio(JSON.parse(String(init.body)).input),
    );

    const result = await synthesizeNarration(paragraphs.join("\n\n"));

    const inputs = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(init.body).input,
    );
    expect(inputs).toEqual(paragraphs);
    expect(result.map((audio) => audio.size)).toEqual(
      paragraphs.map((paragraph) => paragraph.length),
    );
  });

  it("rejects speech synthesis when the text-to-speech role is missing", async () => {
    const modelRoles = createDefaultModelRoles();
    modelRoles.narrator = {
      ...modelRoles.narrator,
      baseUrl: "https://narrator.example/v1",
      apiKey: "narrator-key",
      model: narratorModel,
    };
    useSettingsStore.setState({ modelRoles });

    await expect(synthesizeNarration("Speak this.")).rejects.toThrow(
      /textToSpeech API URL/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects speech synthesis when the text-to-speech voice is blank", async () => {
    const modelRoles = createDefaultModelRoles();
    modelRoles.textToSpeech = {
      ...modelRoles.textToSpeech,
      baseUrl: "https://tts.example/v1",
      apiKey: "tts-key",
      model: textToSpeechModel,
      voice: "   ",
    };
    useSettingsStore.setState({ modelRoles });

    await expect(synthesizeNarration("Speak this.")).rejects.toThrow(/voice/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces speech synthesis provider error messages", async () => {
    fetchMock.mockResolvedValue(
      responseError(400, {
        error: {
          message: "Voice is not available for this model.",
        },
      }),
    );

    await expect(synthesizeNarration("Speak this.")).rejects.toThrow(
      /Voice is not available/,
    );
  });

  it("surfaces OpenRouter raw provider metadata for speech synthesis errors", async () => {
    fetchMock.mockResolvedValue(
      responseError(400, {
        error: {
          message: "Provider returned 400",
          metadata: {
            raw: "voice alloy is not supported by this model",
          },
        },
      }),
    );

    await expect(synthesizeNarration("Speak this.")).rejects.toThrow(
      /voice alloy is not supported/,
    );
  });
});
