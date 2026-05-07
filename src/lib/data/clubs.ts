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
    id: "ai-innovation",
    name: "人工智能创新社",
    shortName: "AI 社",
    slogan: "用算法落地真实问题",
    description:
      "围绕机器学习、计算机视觉和数据建模开展训练营，面向数学建模、数据分析与智能应用方向提供备赛支持。",
    focusAreas: ["数据建模", "机器学习", "计算机视觉", "AI 应用开发"],
    flagshipActivities: [
      {
        id: "ai-bootcamp",
        title: "春季算法训练营",
        when: "每年 3-4 月",
        note: "集中完成建模、特征工程和答辩演练。",
      },
      {
        id: "ai-night",
        title: "每周代码夜航",
        when: "每周三晚",
        note: "以小队模式完成竞赛题复盘和代码评审。",
      },
    ],
    relatedCompetitions: [
      {
        id: "mcm",
        label: "数学建模竞赛",
        summary: "提供选题拆解、论文结构与答辩辅导。",
      },
      {
        id: "datasci",
        label: "数据分析挑战赛",
        summary: "聚焦数据清洗、指标设计和模型解释。",
      },
    ],
    advisorOrContact: {
      advisor: "刘老师（信息工程学院）",
      studentLead: "周同学（22 级）",
      email: "ai-club@college.example",
    },
    joinGuide: "每学期第 2 周开放招新，需完成基础编程测试和一次公开分享。",
    coverImage: "/images/clubs/ai-club.jpg",
    themeColor: "from-cyan-500/20 to-blue-500/10",
  },
  {
    id: "robotics",
    name: "机器人与智能硬件社",
    shortName: "机器人社",
    slogan: "把想法变成可运行的机器",
    description:
      "聚焦机器人控制、嵌入式开发和智能硬件集成，服务电子设计、机器人竞赛与工程实践项目。",
    focusAreas: ["嵌入式系统", "机器人控制", "机械结构", "传感器融合"],
    flagshipActivities: [
      {
        id: "robot-lab",
        title: "周末硬件联调日",
        when: "每周六",
        note: "针对赛前硬件联调和故障定位开展协作。",
      },
      {
        id: "robot-race",
        title: "校内机器人挑战赛",
        when: "每年 10 月",
        note: "用于筛选省赛训练梯队。",
      },
    ],
    relatedCompetitions: [
      {
        id: "robocon",
        label: "机器人竞赛",
        summary: "提供控制算法、机构设计和仿真演练支持。",
      },
      {
        id: "electronic",
        label: "电子设计竞赛",
        summary: "覆盖电路设计、调试策略与文档规范。",
      },
    ],
    advisorOrContact: {
      advisor: "陈老师（智能制造学院）",
      studentLead: "吴同学（23 级）",
      email: "robotics@college.example",
    },
    joinGuide: "接受跨专业报名，优先录取有硬件基础或愿意参加长期实验室值守的同学。",
    coverImage: "/images/clubs/robotics-club.jpg",
    themeColor: "from-violet-500/20 to-indigo-500/10",
  },
  {
    id: "design-media",
    name: "数字媒体设计社",
    shortName: "设计社",
    slogan: "让作品在表达上更有说服力",
    description:
      "支持竞赛中的视觉表达、交互原型和路演材料制作，帮助技术团队把成果转化为可理解、可展示的方案。",
    focusAreas: ["交互设计", "信息可视化", "路演视觉", "作品集表达"],
    flagshipActivities: [
      {
        id: "design-clinic",
        title: "作品打磨门诊",
        when: "每周二晚",
        note: "针对海报、答辩 PPT 和演示视频做一对一优化。",
      },
      {
        id: "pitch-workshop",
        title: "路演表达工作坊",
        when: "每年 5 月",
        note: "模拟评委提问，训练 5 分钟高密度呈现。",
      },
    ],
    relatedCompetitions: [
      {
        id: "innovation",
        label: "创新创业竞赛",
        summary: "强化叙事结构、商业表达和路演节奏。",
      },
      {
        id: "ux",
        label: "交互设计挑战赛",
        summary: "聚焦用户研究、原型测试和设计系统。",
      },
    ],
    advisorOrContact: {
      advisor: "黄老师（艺术与传媒学院）",
      studentLead: "郑同学（21 级）",
      email: "design-media@college.example",
    },
    joinGuide: "可提交任意设计作品作为入社材料，重视协作意识与持续交付能力。",
    coverImage: "/images/clubs/design-club.jpg",
    themeColor: "from-amber-500/25 to-orange-500/10",
  },
  {
    id: "business-strategy",
    name: "商业策略与创新社",
    shortName: "策创社",
    slogan: "把技术成果变成可持续方案",
    description:
      "聚焦商业模型、运营策略与项目管理，为跨学科竞赛提供方案落地、成本测算和展示策略支持。",
    focusAreas: ["商业模型", "运营策略", "项目管理", "市场研究"],
    flagshipActivities: [
      {
        id: "case-lab",
        title: "案例拆解研讨",
        when: "每周四晚",
        note: "围绕往届优秀作品做商业逻辑反推。",
      },
      {
        id: "mentor-day",
        title: "校友导师答疑日",
        when: "每学期 2 次",
        note: "邀请校友评估方案可行性和答辩策略。",
      },
    ],
    relatedCompetitions: [
      {
        id: "challenge-cup",
        label: "挑战杯",
        summary: "支持选题论证、商业计划与展示策略。",
      },
      {
        id: "internet-plus",
        label: "互联网+",
        summary: "强化商业闭环、阶段目标和团队分工。",
      },
    ],
    advisorOrContact: {
      advisor: "宋老师（管理学院）",
      studentLead: "林同学（22 级）",
      email: "strategy@college.example",
    },
    joinGuide: "鼓励技术同学与管理同学混编报名，入社后需要参与至少一个真实项目周期。",
    coverImage: "/images/clubs/strategy-club.jpg",
    themeColor: "from-emerald-500/20 to-teal-500/10",
  },
];

