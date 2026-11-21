function clampScore(value) {
    const number = Number(value);

    if (!Number.isFinite(number)) {
        return null;
    }

    return Math.max(0, Math.min(100, Math.round(number)));
}

export function buildUnifiedSpeechEvaluation(
    result,
    {
        language = 'ar',
        semanticMode = false,
    } = {}
) {
    if (!result || typeof result !== 'object') {
        return result;
    }

    if (result.success !== true) {
        return result;
    }

    const score = clampScore(result.score);

    const transcript =
        typeof result.transcription === 'string'
            ? result.transcription
            : '';

    const targetText =
        typeof result.targetText === 'string'
            ? result.targetText
            : '';

    const feedback =
        typeof result.feedback === 'string'
            ? result.feedback
            : '';

    const isGood = result.isGood === true;

    return {
        // -------------------------------------------------------------
        // Legacy compatibility
        // -------------------------------------------------------------
        ...result,

        // -------------------------------------------------------------
        // Unified evaluation v2
        // -------------------------------------------------------------
        schema_version: 2,

        evaluation_kind:
            semanticMode
                ? 'semantic_answer'
                : 'speech_recognition_match',

        recognition: {
            transcript,
            target_text: targetText,

            match_score:
                semanticMode
                    ? null
                    : score,

            matched:
                semanticMode
                    ? null
                    : isGood,
        },

        semantic: semanticMode
            ? {
                score,
                accepted: isGood,
                feedback,
            }
            : null,

        pronunciation: semanticMode
            ? {
                status: 'not_applicable',
                score: null,
                needs_human_review: false,
            }
            : {
                status: 'not_assessed',
                score: null,
                needs_human_review: true,

                note:
                    language === 'ar'
                        ? 'هذه النتيجة تقيس مدى فهم وتطابق الكلام مع النص المطلوب، ولا تثبت دقة مخارج الحروف.'
                        : 'This result measures speech recognition and text matching. It does not prove articulation accuracy.',
            },

        evaluation_meta: {
            transcription_provider: 'openai',
            evaluator:
                semanticMode
                    ? 'semantic_similarity'
                    : 'text_similarity',

            pipeline_version: 'v2',
            evaluated_at: new Date().toISOString(),
        },
    };
}