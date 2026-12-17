import { Model, DataTypes } from 'sequelize';
import sequelize from '../config/database';

interface ConversationAttributes {
  id?: string;
  name?: string;
  isGroup: boolean;
  /** Group profile image; null → client shows Puurga logo */
  avatarUrl?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
  participants?: {
    id: string;
    name: string;
    username: string;
    avatar?: string;
  }[];
}

class Conversation extends Model<ConversationAttributes> implements ConversationAttributes {
  public id!: string;
  public name?: string;
  public isGroup!: boolean;
  public avatarUrl?: string | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
  public participants?: {
    id: string;
    name: string;
    username: string;
    avatar?: string;
  }[];

  // Add proper typing for associations
  public readonly Participants?: any[];
  public readonly Messages?: any[];
}

Conversation.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    name: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    isGroup: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    avatarUrl: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: 'avatar_url',
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    sequelize,
    modelName: 'Conversation',
    tableName: 'conversations',
    timestamps: true,
  }
);

// Define associations will be set up in associations.ts to avoid circular dependencies

export default Conversation; 