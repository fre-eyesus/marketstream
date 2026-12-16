import { Kafka } from "kafkajs";

export async function checkKafka(options: {
  brokers: string[];
  clientId?: string;
}): Promise<void> {
  const kafka = new Kafka({
    clientId: options.clientId ?? "marketstream-ready",
    brokers: options.brokers,
    connectionTimeout: 1500,
    requestTimeout: 1500,
  });
  const admin = kafka.admin();
  await admin.connect();
  try {
    await admin.describeCluster();
  } finally {
    await admin.disconnect();
  }
}
