export const APP_NAME = 'Tianlai';
export const APP_ID = 'tianlai';
export const DB_FILENAME = 'tianlai.sqlite';
/** 快捷键展示形式转换（Super→Win、Control→Ctrl，面向用户的文案用） */
export const displayAccel = (accel: string): string =>
  (accel || '').replace(/Super/g, 'Win').replace(/Control/g, 'Ctrl');
