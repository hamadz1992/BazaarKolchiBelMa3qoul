// Decides whether a local user can be paired with a phone, before asking the cloud.
// The cloud only knows users that were synced with a password and are active,
// so a local user that fails these checks would otherwise produce a vague 404.
export function pairingUserProblem(row) {
  if (!row) return 'المستخدم المختار غير موجود على هذا الكمبيوتر. اختر مستخدماً آخر من شاشة المستخدمين.';
  if (!row.active) return 'المستخدم المختار غير مفعّل. فعّله من شاشة المستخدمين ثم أعد المحاولة.';
  if (!row.has_password) return 'المستخدم المختار ليس له كلمة مرور، لذلك لا يُزامن إلى السحابة. عيّن له كلمة مرور ثم أعد المحاولة.';
  return null;
}
