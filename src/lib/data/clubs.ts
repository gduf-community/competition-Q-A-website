export interface ClubRecord {
  id: string;
  name: string;
  shortName: string;
  slogan: string;
  description: string;
  focusAreas: string[];
  joinGuide: string;
  themeColor: string;
}

export const clubsData: ClubRecord[] = [
  {
    id: "quant-investment",
    name: "量化投资工作室",
    shortName: "量化投资",
    slogan: "以AI赋能量化，用实战锤炼能力",
    description:
      "融合AI+量化技术，主打竞赛历练、项目实操与科研创作，依托专业师资与专属场地，打造系统化学习成长平台，带你解锁金融科技、数据建模与算法应用新领域。",
    focusAreas: ["量化投资", "AI金融融合", "数学建模", "数据分析", "算法编程"],
    joinGuide: "关注每学期招新通知，欢迎对量化、AI、数学建模感兴趣的同学加入。",
    themeColor: "from-cyan-500/20 to-blue-500/10",
  },
  {
    id: "java-tribe",
    name: "爪哇部落",
    shortName: "爪哇部落",
    slogan: "汇聚IT同好，共探技术成长之路",
    description:
      "以博采众长、共同进步为理念，搭建校内优质IT交流学习平台，常态化开展各类技术分享活动。这里可交流学习、考研经验，也能对接行业大厂前辈汲取经验，同时配备学习资料与内推资源，营造浓厚的技术氛围。",
    focusAreas: ["产品设计", "视觉创意设计", "前端开发", "后端开发", "算法研发"],
    joinGuide: "欢迎所有对IT技术感兴趣的同学加入，关注每学期招新信息。",
    themeColor: "from-orange-500/20 to-red-500/10",
  },
  {
    id: "ai-studio",
    name: "人工智能工作室",
    shortName: "AI工作室",
    slogan: "深耕本地大模型，打造AI学习实践平台",
    description:
      "围绕大模型本地化部署、AI应用开发、知识库搭建与智能体实践，搭建面向技术学习、项目实训、竞赛支持和经验交流的实践平台。",
    focusAreas: ["智能体开发", "工作流自动化", "大模型应用", "本地化部署", "知识库搭建"],
    joinGuide: "对AI技术感兴趣的同学均可报名，关注学期招新通知。",
    themeColor: "from-violet-500/20 to-purple-500/10",
  },
  {
    id: "bricks-team",
    name: "机器人工作室",
    shortName: "机器人工作室",
    slogan: "以机甲竞技践行工程理想",
    description:
      "广金首支深耕RoboMaster赛事的机器人战队BRICKS所属工作室，依托硬核技术打造竞技团队，专注培养综合型工程技术人才。BRICKS战队征战RoboMaster机甲大师高校系列赛（RMU），汇聚全国百余所高校同台比拼。",
    focusAreas: ["机械设计", "嵌入式开发", "视觉算法", "宣传运营"],
    joinGuide: "欢迎机械、嵌入式、视觉算法、宣传运营各方向同学加入，详情关注招新公告。",
    themeColor: "from-rose-500/20 to-red-500/10",
  },
  {
    id: "acm-team",
    name: "ACM集训队",
    shortName: "ACM集训队",
    slogan: "算法为剑，代码为盾",
    description:
      "以算法为刃，用代码锤炼实战能力。主打ICPC/CCPC等高水平算法竞赛，依托系统化训练体系与学长指导，常态化开展算法训练与模拟赛，帮助同学们扎实掌握数据结构与算法知识，锤炼编程思维与问题解决能力，备战算法赛事，与全国高校同台竞技。",
    focusAreas: ["ICPC/CCPC", "算法竞赛", "数据结构", "团队协作", "程序设计"],
    joinGuide: "欢迎对ACM-ICPC/CCPC比赛等算法比赛感兴趣的同学加入，关注每学期招新信息。",
    themeColor: "from-emerald-500/20 to-green-500/10",
  },
];
