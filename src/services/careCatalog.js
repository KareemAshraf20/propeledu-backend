// Stable identifiers. Completion is evidence, never automatic clinical mastery.
const entries = [
  ["sounds", 0, "التدرب على مخارج الحروف", null],
  ["words", 1, "تسمية المفردات", "completed_words"],
  ["verbs", 2, "التدرب على الأفعال والجمل", "completed_sentences"],
  ["gender", 2, "تمييز المذكر والمؤنث", "verb_gender_game"],
  ["professions", 2, "التعرف على المهن", "professions_game"],
  ["colors", 3, "تمييز الألوان", "colors_game"],
  ["shapes", 3, "تمييز الأشكال", "shapes"],
  ["puzzles", 3, "تركيب الأشكال", "shapes_puzzle"],
  ["places", 4, "التعرف على الأماكن", "places"],
  ["part_whole", 4, "تمييز الجزء من الكل", "part_of_whole_game"],
  ["wrong", 4, "تحديد الخطأ", "whats_wrong_game"],
  ["feelings", 5, "التعرف على المشاعر", "feelings"],
  ["odd", 5, "تمييز ما لا ينتمي", "odd_one_out_game"],
  ["sequence", 6, "ترتيب الأفعال المتسلسلة", "sequential_actions_game"],
  ["cause", 6, "السبب والنتيجة", "cause_effect"],
  ["sentence", 6, "إكمال الجملة", "complete_sentence_game"],
  ["place_time", 7, "ظروف المكان", "zaraf_makan"],
  ["time", 7, "ظروف الزمان", "zaraf_zaman"],
  ["sdp", 8, "المفرد والمثنى والجمع", "sdp_game"],
  ["body", 9, "التعرف على أجزاء الجسم", "body_parts_game"],
  ["matching", 9, "المطابقة", "matching_game"],
  ["difference", 9, "إيجاد الاختلافات", "spot_difference_game"],
  ["do", 10, "أنا أفعل", "ana_afal"],
  ["request", 10, "أنا أطلب", "ana_atlub"],
  ["ownership", 10, "حقي وملكي", "haqqi_wa_milki"],
  ["take", 10, "هات وخذ", "hat_wa_khuz"],
  ["numbers", 10, "جزيرة الأرقام", "numbers_island"],
  ["plural", 10, "المفرد والجمع", "singular_plural"],
  ["learn_colors", 3, "التعرف على أسماء الألوان", "colors"],
  ["opposites", 3, "المتضادات — المرحلة الأولى", "opposites_quiz"],
  ["opposites2", 3, "المتضادات — المرحلة الثانية", "opposites_level2"],
  ["profession_gender", 4, "المهن وأدواتها", "professions_gender_game"],
  ["sequence5", 5, "الأفعال المتسلسلة", "sequential_actions_game"],
  ["verb_match", 7, "مطابقة الأفعال", "verb_match_game"],
  ["juice", 9, "الفاكهة والعصير", "fruit_juice_game"],
  ["shadow_drag", 9, "سحب الظل", "shadow_drag_game"],
  ["shadow_match", 9, "مطابقة الظل", "shadow_match_game"],
  ["opposites9", 9, "المتضادات — المرحلة الأولى", "opposites_quiz"],
  ["opposites29", 9, "المتضادات — المرحلة الثانية", "opposites_level2"],
  ["part_whole9", 9, "تمييز الجزء من الكل", "part_of_whole_game"],
  ["sentence9", 9, "إكمال الجملة", "complete_sentence_game"],
  ["profession_gender9", 9, "المهن وأدواتها", "professions_gender_game"],
  ["wrong_expressive", 10, "ما الخطأ — تعبير", "ma_al_khata"],
  ["odd_expressive", 10, "ما لا ينتمي — تعبير", "ma_la_yantami"],
  [
    "difference_expressive",
    10,
    "أوجد الاختلاف — تعبير",
    "spot_difference_expressive",
  ],
];
export const careCatalog = entries.map(([id, level, title, progressKey]) => ({
  id,
  level,
  title,
  progressKey,
}));
export function goalEvidence(goal, progress) {
  const item = careCatalog.find((x) => x.id === goal.catalog_id);
  if (!item?.progressKey) return null;
  const value = progress?.[`level${item.level}_progress`]?.[item.progressKey];
  if (value == null) return null;
  if (Array.isArray(value))
    return {
      practiced_items: [...new Set(value)],
      target_recorded: goal.target_text
        ? value.includes(goal.target_text)
        : null,
    };
  return value;
}
