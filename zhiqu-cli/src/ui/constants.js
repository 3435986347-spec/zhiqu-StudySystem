// 几个模块都要用的常量：放一处，别各抄一份（抄一份改一处就分叉了）。

/** 菜单、选择器一次显示几行（超出的用「共 N 个」提示）。 */
export const MENU_ROWS = 8;

/** 粘贴超过这么长（或者有换行）就在输入行里放一个占位，回车时换回原文。 */
export const PASTE_INLINE_MAX = 500;

/** 输入行里那个占位的样子。 */
export const PASTE_TOKEN = /\[粘贴 #(\d+) · \d+ (?:行|字)\]/g;
