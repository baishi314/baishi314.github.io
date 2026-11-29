import type { FriendLink, FriendsPageConfig } from "../types/friendsConfig";

// 可以在src/content/spec/friends.md中编写友链页面下方的自定义内容

// 友链页面配置
export const friendsPageConfig: FriendsPageConfig = {
	// 页面标题，如果留空则使用 i18n 中的翻译
	title: "",

	// 页面描述文本，如果留空则使用 i18n 中的翻译
	description: "",

	// 是否显示底部自定义内容（friends.mdx 中的内容）
	showCustomContent: true,

	// 是否显示评论区，需要先在commentConfig.ts启用评论系统
	showComment: true,

	// 是否开启随机排序配置，如果开启，就会忽略权重，构建时进行一次随机排序
	randomizeSort: false,
};

// 友链配置
export const friendsConfig: FriendLink[] = [
	{
		title: "张文凯 · 个人主页",
		imgurl: "https://zwkwww.top/media/d40340b812bb431c",
		desc: "同校同学的个人小站：全站单文件构建，还塞了个能敲命令的 AI 终端。",
		siteurl: "https://zwkwww.top",
		tags: ["Blog"],
		weight: 11,
		enabled: true,
	},
	{
		title: "AstraTake · 星间造境",
		imgurl: "https://astratake.com/favicon.svg",
		desc: "个人博客与作品主页，收录网页应用与硬件项目。",
		siteurl: "https://astratake.com/",
		tags: ["Blog"],
		weight: 10,
		enabled: true,
	},
];

// 获取启用的友链并进行排序
export const getEnabledFriends = (): FriendLink[] => {
	const friends = friendsConfig.filter((friend) => friend.enabled);

	if (friendsPageConfig.randomizeSort) {
		return friends.sort(() => Math.random() - 0.5);
	}

	return friends.sort((a, b) => b.weight - a.weight);
};
