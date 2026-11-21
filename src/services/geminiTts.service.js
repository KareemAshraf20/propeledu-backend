import { GoogleGenAI } from '@google/genai';
import { config } from '../config.js';
import { AppError } from '../utils/AppError.js';

let client = null;

function getClient() {
    if (!config.googleApiKey) {
        throw new AppError('GOOGLE_API_KEY not configured', 500);
    }

    if (!client) {
        client = new GoogleGenAI({
            apiKey: config.googleApiKey,
        });
    }

    return client;
}

export async function geminiTextToSpeech(
    text,
    {
        slow = false,
        voice = config.geminiTtsVoice,
        model = config.aiModels.geminiTts,
    } = {}
) {
    if (!text || typeof text !== 'string' || !text.trim()) {
        throw new AppError('Text is required', 400);
    }

    const ai = getClient();

    const style = slow
        ? 'Speak slowly, clearly, warmly, and naturally for a child practicing pronunciation.'
        : 'Speak clearly, warmly, and naturally for a child learning.';

    try {
        const interaction = await ai.interactions.create({
            model,

            input: [
                {
                    type: 'user_input',
                    content: [
                        {
                            type: 'text',
                            text: text.trim(),
                            annotations: [
                                {
                                    type: 'speech_metadata',
                                    style,
                                },
                            ],
                        },
                    ],
                },
            ],

            response_format: {
                type: 'audio',
                mime_type: 'audio/wav',
            },

            generation_config: {
                speech_config: [
                    {
                        voice,
                    },
                ],
            },
        });

        const audioData = interaction?.output_audio?.data;

        if (!audioData) {
            throw new AppError(
                'Gemini TTS returned no audio',
                502
            );
        }

        return {
            buffer: Buffer.from(audioData, 'base64'),
            mimeType: 'audio/wav',
            extension: 'wav',
            model,
            voice,
        };
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError(
            error?.message ||
            'Gemini text-to-speech failed',
            502
        );
    }
}