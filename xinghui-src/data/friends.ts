export interface Friend { id: string; name: string; url: string; description: string; avatar: string; themeColor: string; }

export const friendsData: Friend[] = [
  {
    id: "zwkwww",
    name: "张文凯 · 个人主页",
    description: "同校同学的个人小站，纯手工打造的个人主页，还会写单 HTML 的 FPS。",
    avatar: "/avatars/zwkwww.webp",
    url: "https://zwkwww.top",
    themeColor: "rgba(45, 212, 191, 0.5)",
  },
  {
    id: "astratake",
    name: "AstraTake · 星间造境",
    description: "个人博客与作品主页，收录网页应用与硬件项目。",
    avatar: "https://astratake.com/favicon.svg",
    url: "https://astratake.com/",
    themeColor: "rgba(56, 189, 248, 0.5)",
  },
];
