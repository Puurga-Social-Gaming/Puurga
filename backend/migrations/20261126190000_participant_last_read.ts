import { QueryInterface, DataTypes } from 'sequelize';

/** Per-user unread cursor for group/1:1 badges */
export async function up(queryInterface: QueryInterface): Promise<void> {
  const table = await queryInterface.describeTable('conversation_participants');
  if (!table.last_read_at) {
    await queryInterface.addColumn('conversation_participants', 'last_read_at', {
      type: DataTypes.DATE,
      allowNull: true,
    });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const table = await queryInterface.describeTable('conversation_participants');
  if (table.last_read_at) {
    await queryInterface.removeColumn('conversation_participants', 'last_read_at');
  }
}
