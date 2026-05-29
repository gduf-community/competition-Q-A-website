export interface ClubDirection {
  id: string;
  label: string;
  summary: string;
}

export interface ClubActivity {
  id: string;
  title: string;
  when: string;
  note: string;
}

export interface ClubContact {
  advisor: string;
  studentLead: string;
  email: string;
}

export interface ClubRecord {
  id: string;
  name: string;
  shortName: string;
  slogan: string;
  description: string;
  focusAreas: string[];
  flagshipActivities: ClubActivity[];
  relatedCompetitions: ClubDirection[];
  advisorOrContact: ClubContact;
  joinGuide: string;
  coverImage: string;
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
    flagshipActivities: [
      {
        id: "quant-competition",
        title: "竞赛集训",
        when: "赛事周期内",
        note: "深耕数模国赛、美赛、大湾区杯金融数模赛、蓝桥杯、程序设计竞赛、中国高校计算机大赛、人工智能创意赛等国省级赛事。",
      },
      {
        id: "quant-project",
        title: "项目实战与论文写作",
        when: "学期内持续",
        note: "结合真实金融场景开展项目实操与科研论文写作。",
      },
      {
        id: "quant-kaggle",
        title: "Kaggle/QuantConnect 特训",
        when: "假期及周末",
        note: "征战Kaggle、QuantConnect、阿里云天池等国际量化与AI赛事。",
      },
    ],
    relatedCompetitions: [
      {
        id: "math-modeling",
        label: "数学建模竞赛",
        summary: "提供选题拆解、模型构建与论文答辩辅导。",
      },
      {
        id: "quant-finance",
        label: "量化金融赛事",
        summary: "聚焦股价预测、因子挖掘、风险建模等方向。",
      },
    ],
    advisorOrContact: {
      advisor: "专业导师团队",
      studentLead: "待更新",
      email: "quant@college.example",
    },
    joinGuide: "关注每学期招新通知，欢迎对量化、AI、数学建模感兴趣的同学加入。",
    coverImage: "/images/clubs/quant-club.jpg",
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
    flagshipActivities: [
      {
        id: "java-sharing",
        title: "技术分享会",
        when: "定期举办",
        note: "涵盖产品、设计、前端、后端、算法等多方向技术交流。",
      },
      {
        id: "java-alumni",
        title: "大厂前辈交流",
        when: "学期内不定期",
        note: "邀请行业大厂校友分享经验，提供内推资源对接。",
      },
    ],
    relatedCompetitions: [
      {
        id: "programming",
        label: "程序设计竞赛",
        summary: "提供算法训练与技术交流支持。",
      },
      {
        id: "innovation-it",
        label: "IT创新赛事",
        summary: "覆盖产品设计与全栈开发方向。",
      },
    ],
    advisorOrContact: {
      advisor: "待更新",
      studentLead: "待更新",
      email: "java-tribe@college.example",
    },
    joinGuide: "欢迎所有对IT技术感兴趣的同学加入，关注每学期招新信息。",
    coverImage: "/images/clubs/java-tribe.jpg",
    themeColor: "from-orange-500/20 to-red-500/10",
  },
  {
    id: "ai-studio",
    name: "人工智能工作室",
    shortName: "AI工作室",
    slogan: "深耕本地大模型，打造AI学习实践平台",
    description:
      "专注本地化AI大模型研发，搭建技术交流阵地，帮助同学们系统学习人工智能相关知识与实操技能。",
    focusAreas: ["AI大模型本地化部署", "知识库搭建", "工作流开发", "RAG技术应用"],
    flagshipActivities: [
      {
        id: "ai-local-dev",
        title: "AI大模型本地化开发",
        when: "学期内持续",
        note: "开展AI大模型本地化部署与开发工作。",
      },
      {
        id: "ai-dify",
        title: "Dify平台实践",
        when: "定期开展",
        note: "借助Dify等平台搭建知识库与业务工作流。",
      },
    ],
    relatedCompetitions: [
      {
        id: "ai-competition",
        label: "人工智能赛事",
        summary: "聚焦AI应用与模型开发方向。",
      },
      {
        id: "ai-innovation",
        label: "AI创新赛",
        summary: "支持RAG应用与智能体开发。",
      },
    ],
    advisorOrContact: {
      advisor: "待更新",
      studentLead: "待更新",
      email: "ai-studio@college.example",
    },
    joinGuide: "对AI技术感兴趣的同学均可报名，关注学期招新通知。",
    coverImage: "/images/clubs/ai-studio.jpg",
    themeColor: "from-violet-500/20 to-purple-500/10",
  },
  {
    id: "bricks-team",
    name: "BRICKS战队",
    shortName: "BRICKS",
    slogan: "以机甲竞技践行工程理想",
    description:
      "广金首支深耕RoboMaster赛事的机器人战队，依托硬核技术打造竞技团队，专注培养综合型工程技术人才。征战RoboMaster机甲大师高校系列赛（RMU），汇聚全国百余所高校同台比拼。",
    focusAreas: ["机械设计", "电控开发", "视觉算法", "宣传运营"],
    flagshipActivities: [
      {
        id: "bricks-rm",
        title: "RoboMaster备赛训练",
        when: "赛季周期内",
        note: "围绕RMU赛事进行机器人设计、制作与调试。",
      },
      {
        id: "bricks-tech",
        title: "技术组例会",
        when: "每周进行",
        note: "机械组、电控组、视觉算法组、宣运组各自开展专项训练。",
      },
    ],
    relatedCompetitions: [
      {
        id: "rmu",
        label: "RoboMaster机甲大师高校系列赛",
        summary: "教育部A类学科竞赛，国内顶尖大学生机器人赛事。",
      },
      {
        id: "robot-tech",
        label: "机器人技术赛",
        summary: "覆盖机械、电控、视觉算法综合方向。",
      },
    ],
    advisorOrContact: {
      advisor: "待更新",
      studentLead: "待更新",
      email: "bricks@college.example",
    },
    joinGuide: "欢迎机械、电控、视觉算法、宣传运营各方向同学加入，详情关注招新公告。",
    coverImage: "/images/clubs/bricks-team.jpg",
    themeColor: "from-rose-500/20 to-red-500/10",
  },
];
