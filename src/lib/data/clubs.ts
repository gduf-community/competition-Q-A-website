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
    shortName: "量化工作室",
    slogan: "",
    description:
      "聚焦量化交易策略研究、金融数据分析与投资模型构建，帮助学生掌握从数据获取、因子挖掘、策略回测到风险评估的完整量化研究流程。",
    focusAreas: ["量化策略", "金融数据分析", "因子研究", "策略回测"],
    flagshipActivities: [
      {
        id: "quant-clinic",
        title: "拓扑数据分析学习班",
        when: "每周三晚",
        note: "围绕拓扑在真实金融市场中的算法与落地进行学习。",
      },
    ],
    relatedCompetitions: [
      {
        id: "math-modeling",
        label: "数学建模竞赛",
        summary: "强化数据处理、统计建模和结果解释能力。",
      },
      {
        id: "quant-trading",
        label: "大数据挑战赛",
        summary: "聚焦因子挖掘、策略回测、组合优化与风险管理。",
      },
    ],
    advisorOrContact: {
      advisor: "徐鹏程老师，廖文辉院长",
      studentLead: "李同学（24 级）",
      email: "19210109091@163.com",
    },
    joinGuide: "可提交量化策略报告、数据分析项目或编程作品作为入社材料，重视数学基础、编程能力与严谨的研究习惯。",
    coverImage: "/images/clubs/quant-club.jpg",
    themeColor: "from-emerald-500/25 to-cyan-500/10",
  },
  {
    id: "ai-innovation",
    name: "人工智能创新工作室",
    shortName: "AI 工作室",
    slogan: "以智能算法赋能真实场景",
    description:
      "聚焦机器学习、计算机视觉、数据挖掘与智能应用开发，面向数学建模、数据分析、AI 创新应用等方向开展系统训练、项目实践与竞赛辅导，培养具备算法思维、工程实现能力和问题解决能力的复合型学生团队。",
    focusAreas: ["数据建模", "机器学习", "计算机视觉", "智能应用开发"],
    flagshipActivities: [
      {
        id: "ai-night",
        title: "AI 项目实践",
        when: "每周四晚",
        note: "以小组协作形式推进竞赛复盘、代码评审、模型优化。",
      },
    ],
    relatedCompetitions: [
      {
        id: "datasci",
        label: "人工智能创意赛赛",
        summary: "聚焦人工智能应用创意、方案设计、模型实现、结果展示与创新价值表达。",
      },
    ],
    advisorOrContact: {
      advisor: "徐鹏程老师",
      studentLead: "林同学（24 级）",
      email: "topoxu@gduf.edu.cn",
    },
    joinGuide:
      "每学期前 4 周开放招新，报名者需完成基础编程测试，并参与一次技术分享或项目展示。",
    coverImage: "/images/clubs/ai-club.jpg",
    themeColor: "from-cyan-500/20 to-blue-500/10",
  },
  {
    id: "robomaster",
    name: "机甲大师战队",
    shortName: "BRICKS工作室",
    slogan: "为赛场而造，让机器人真正战斗",
    description:
      "专注 RoboMaster 机甲大师赛事，围绕机器人整机设计、嵌入式控制、视觉识别、自动瞄准、云台控制、底盘运动、电控调试与赛事运营开展长期训练，培养具备工程实战能力、团队协作能力和赛场执行力的学生竞赛团队。",
    focusAreas: ["嵌入式电控", "机器人视觉", "机械结构设计", "运动控制", "赛事运营"],
    flagshipActivities: [
      {
        id: "rm-debug-day",
        title: "赛季机器人联调日",
        when: "每天",
        note: "围绕步兵、英雄、工程、哨兵等机器人开展机械、电控、视觉与整车联调。",
      },
      {
        id: "rm-scrimmage",
        title: "校内机甲对抗训练赛",
        when: "赛季集训期间",
        note: "模拟 RoboMaster 正式赛制，进行战术演练、机器人压测和赛场问题复盘。",
      },
    ],
    relatedCompetitions: [
      {
        id: "robomaster",
        label: "RoboMaster 机甲大师高校系列赛",
        summary: "面向步兵、英雄、工程、哨兵、飞镖等机器人方向，提供整机研发、赛前调试与战术训练支持。",
      },
      {
        id: "robomaster-ai",
        label: "RoboMaster 机甲大师人工智能挑战赛",
        summary: "聚焦机器人视觉识别、目标检测、自动瞄准、导航决策与自主对抗能力训练。",
      },
    ],
    advisorOrContact: {
      advisor: "徐鹏程老师",
      studentLead: "李同学（24 级）",
      email: "topoxu@gduf.edu.cn",
    },
    joinGuide:
      "面向机械、电控、视觉、算法、运营等方向招新。优先录取具备长期参赛意愿、工程实践基础或能够稳定参与实验室研发值守的同学。",
    coverImage: "/images/clubs/robomaster-club.jpg",
    themeColor: "from-red-500/20 to-orange-500/10",
  },
  {
    id: "java-tribe",
    name: "爪哇部落",
    shortName: "技术社",
    slogan: "以竞赛牵引学习，用技术驱动成长",
    description:
      "爪哇部落是面向蓝桥杯程序设计大赛、华为 ICT 大赛及软件开发实践的学生技术社团，下设算法组、ICT 组、前端组和后端组三个方向。社团围绕算法训练、程序设计、网络技术、云计算、人工智能、Web 开发与项目实践开展日常学习与协作，帮助成员提升竞赛能力、工程实践能力和团队协作能力。",
    focusAreas: [
      "蓝桥杯备赛",
      "华为 ICT 大赛",
      "算法训练",
      "云计算与网络技术",
      "软件开发实践",
      "项目协作"
    ],
    flagshipActivities: [
      {
        id: "lanqiao-training",
        title: "蓝桥杯算法专项训练",
        when: "每周固定训练",
        note: "围绕 Java / C++ 程序设计、基础算法、数据结构、搜索、动态规划、图论和历年真题开展刷题训练、题解讲解与赛前模拟。",
      },
      {
        id: "huawei-ict-training",
        title: "华为 ICT 技术训练营",
        when: "赛前集中训练",
        note: "围绕华为 ICT 大赛相关方向，开展网络基础、云计算、人工智能、计算机基础与实验实训，提升成员 ICT 综合应用能力。",
      },
      {
        id: "project-practice",
        title: "软件项目开发实践",
        when: "阶段性开展",
        note: "结合前端、后端与数据库技术，组织成员完成小型系统开发、接口联调、功能实现和项目展示，为竞赛作品与工程实践积累经验。",
      },
    ],
    relatedCompetitions: [
      {
        id: "lanqiao",
        label: "蓝桥杯程序设计大赛",
        summary: "作为社团重点竞赛方向，提供算法刷题路线、历年真题复盘、赛前模拟、题解讲解和参赛辅导。",
      },
      {
        id: "huawei-ict",
        label: "华为 ICT 大赛",
        summary: "围绕网络、云计算、人工智能等 ICT 技术方向开展学习训练、实验实践、组队选拔与赛前辅导。",
      },
      {
        id: "software-design",
        label: "软件设计与开发类竞赛",
        summary: "由前端组和后端组协同支持系统开发、功能实现、接口联调、项目部署与作品展示。",
      },
    ],
    advisorOrContact: {
      advisor: "徐鹏程老师）",
      studentLead: "郭同学（22 级）",
      email: "topoxu@gduf.edu.cn",
    },
    joinGuide:
      "社团按算法组、ICT 组、前端组和后端组方向招新。算法组主要面向蓝桥杯程序设计大赛，开展算法刷题、真题复盘和赛前训练；ICT 组主要面向华为 ICT 大赛，学习网络技术、云计算、人工智能和相关实验内容；前端组和后端组主要支持软件项目开发与竞赛作品实现。报名同学可根据兴趣选择方向，入社后需参与对应方向的日常训练、项目实践或竞赛备赛。",
    coverImage: "/images/clubs/java-tribe.jpg",
    themeColor: "from-emerald-500/20 to-teal-500/10",
  }
];

